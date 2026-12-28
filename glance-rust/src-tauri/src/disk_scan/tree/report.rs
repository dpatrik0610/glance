use std::io::BufRead;

use super::*;

// WinDirStat CSV type and status flags.
const TYPE_MASK: u32 = 0x7ff;
const DRIVE: u32 = 1 << 1;
const DIRECTORY: u32 = 1 << 2;
const FILE: u32 = 1 << 3;
const SCAN_ERROR: u32 = (1 << 11) | (1 << 14);
const OUTSIDE_LOCAL_TREE: u32 = (1 << 12) | (1 << 13) | (1 << 15) | 0x00f0_0000;
const INVALID: &str = "WinDirStat produced an invalid or unsupported scan report.";

struct Row<'a> {
    path: &'a Path,
    logical: u64,
    physical: u64,
    flags: u32,
}

impl Row<'_> {
    fn parse(line: &str) -> Result<Row<'_>> {
        // A Windows path can contain commas but cannot contain a double quote.
        let (path, fields) = line
            .strip_prefix('"')
            .and_then(|line| line.split_once("\","))
            .ok_or(INVALID)?;
        let mut fields = fields.split(',');
        let logical = fields
            .nth(2)
            .and_then(|value| value.parse().ok())
            .ok_or(INVALID)?;
        let physical = match fields.next().ok_or(INVALID)? {
            "" => logical,
            value => value.parse().map_err(|_| INVALID)?,
        };
        let flags = fields.nth(2).ok_or(INVALID)?.trim();
        let flags =
            u32::from_str_radix(flags.trim_start_matches("0x").trim_start_matches("0X"), 16)
                .map_err(|_| INVALID)?;
        Ok(Row {
            path: Path::new(path),
            logical,
            physical,
            flags,
        })
    }
}

impl Tree {
    pub(super) fn import_report(
        &mut self,
        mut reader: impl BufRead,
        partial: bool,
        mut check: impl FnMut(Progress) -> Result<()>,
    ) -> Result<Progress> {
        let mut line = String::new();
        reader.read_line(&mut line).map_err(|_| INVALID)?;
        line.clear();
        reader.read_line(&mut line).map_err(|_| INVALID)?;
        let root = Row::parse(line.trim_end_matches(['\r', '\n']))?;
        let scanned_root = root.path.to_str().ok_or(INVALID)?.trim_end_matches('\\');
        let requested_root = self.dirs[0]
            .path
            .to_str()
            .ok_or(INVALID)?
            .trim_end_matches('\\');
        if !matches!(root.flags & TYPE_MASK, DRIVE | DIRECTORY)
            || !scanned_root.eq_ignore_ascii_case(requested_root)
            || root.flags & OUTSIDE_LOCAL_TREE != 0
        {
            return Err(INVALID.into());
        }
        self.dirs[0].totals.skipped = u64::from(partial || root.flags & SCAN_ERROR != 0);

        let mut open = vec![0];
        let mut progress = Progress {
            source: Source::WinDirStat,
            ..Progress::default()
        };
        let mut rows = 0usize;
        loop {
            line.clear();
            if reader.read_line(&mut line).map_err(|_| INVALID)? == 0 {
                break;
            }
            rows += 1;
            if rows.is_multiple_of(256) {
                check(progress)?;
            }
            let line = line.trim_end_matches(['\r', '\n']);
            if line.is_empty() {
                continue;
            }
            let row = Row::parse(line)?;
            let kind = row.flags & TYPE_MASK;
            if !matches!(kind, DIRECTORY | FILE) {
                continue;
            }
            let Some(parent) = row.path.parent() else {
                return Err(INVALID.into());
            };
            let Some(depth) = open.iter().rposition(|&i| {
                let expected = &self.dirs[i].path;
                expected == parent
                    || expected
                        .as_os_str()
                        .as_encoded_bytes()
                        .eq_ignore_ascii_case(parent.as_os_str().as_encoded_bytes())
            }) else {
                // A reparse point and its descendants are intentionally omitted.
                continue;
            };
            open.truncate(depth + 1);
            let parent = open[depth];
            if row.flags & OUTSIDE_LOCAL_TREE != 0 {
                self.dirs[parent].totals.skipped += 1;
                continue;
            }
            let name = row
                .path
                .file_name()
                .and_then(|name| name.to_str())
                .ok_or(INVALID)?;
            if name.ends_with(['.', ' ']) || name.contains([':', '\0']) {
                self.dirs[parent].totals.skipped += 1;
                continue;
            }
            if kind == FILE {
                progress.files += 1;
                progress.bytes = progress.bytes.checked_add(row.physical).ok_or(INVALID)?;
                let totals = &mut self.dirs[parent].totals;
                totals.files += 1;
                totals.bytes += row.physical;
                if row.physical < SMALL_FILE {
                    totals.kinds[0] += row.physical;
                    continue;
                }
                totals.kinds[category(name)] += row.physical;
            }
            let metadata = fs::symlink_metadata(row.path)
                .ok()
                .filter(|meta| !reparse(meta) && meta.is_dir() == (kind == DIRECTORY));
            let stamp = metadata
                .filter(|meta| kind == DIRECTORY || meta.len() == row.logical)
                .as_ref()
                .map(Stamp::from_metadata);
            let id = (kind == DIRECTORY).then(|| {
                let i = self.dirs.len();
                self.dirs.push(Directory {
                    path: row.path.to_owned(),
                    parent: Some(parent),
                    totals: Totals {
                        skipped: u64::from(row.flags & SCAN_ERROR != 0),
                        ..Totals::default()
                    },
                    ..Directory::default()
                });
                open.push(i);
                self.base + i
            });
            let entry = Entry {
                id,
                name: name.into(),
                bytes: row.physical,
                kind: if kind == DIRECTORY {
                    Kind::Folder
                } else {
                    Kind::File
                },
                stamp,
            };
            self.dirs[parent].entries.push(entry);
        }
        check(progress)?;
        Ok(progress)
    }
}
