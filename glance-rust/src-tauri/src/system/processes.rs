use std::{collections::HashMap, slice};

use ntapi::ntexapi::{
    NtQuerySystemInformation, SYSTEM_PROCESS_INFORMATION, SystemProcessInformation,
};
use serde::Serialize;
use windows_sys::Win32::Foundation::STATUS_INFO_LENGTH_MISMATCH;

const MAX_BUFFER_BYTES: usize = 64 * 1024 * 1024;

#[derive(Default)]
pub(super) struct Processes {
    buffer: Vec<u64>,
    previous: HashMap<usize, Counters>,
    current: HashMap<usize, Counters>,
}

#[derive(Clone, Copy)]
struct Counters {
    created: i64,
    cpu: u64,
    io: u64,
}

impl Counters {
    fn since(self, before: Self) -> Option<(u64, u64)> {
        if self.created != before.created {
            return None;
        }
        Some((
            self.cpu.checked_sub(before.cpu)?,
            self.io.checked_sub(before.io)?,
        ))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ProcessGroup {
    name: String,
    count: u32,
    working_set_bytes: u64,
    cpu_percent: Option<f64>,
    io_bytes_per_second: Option<f64>,
}

impl Processes {
    pub(super) fn sample(
        &mut self,
        interval: Option<f64>,
        logical_processors: u32,
    ) -> Option<Vec<ProcessGroup>> {
        let Some(length) = read_process_list(&mut self.buffer) else {
            self.previous.clear();
            return None;
        };
        let base = self.buffer.as_ptr().cast::<u8>();
        let mut groups = HashMap::<String, ProcessGroup>::new();
        self.current.clear();
        let mut offset = 0;
        loop {
            let end = offset + size_of::<SYSTEM_PROCESS_INFORMATION>();
            if end > length {
                self.previous.clear();
                return None;
            }
            // SAFETY: A successful query filled the buffer. This fixed-size record fits.
            let row = unsafe {
                base.add(offset)
                    .cast::<SYSTEM_PROCESS_INFORMATION>()
                    .read_unaligned()
            };
            let pid = row.UniqueProcessId as usize;
            if pid != 0 {
                let name = process_name(&row, &self.buffer, length).unwrap_or_else(|| {
                    if pid == 4 {
                        "System".into()
                    } else {
                        format!("PID {pid}")
                    }
                });
                let name = match name.get(name.len().saturating_sub(4)..) {
                    Some(suffix) if suffix.eq_ignore_ascii_case(".exe") => &name[..name.len() - 4],
                    _ => &name,
                };
                let group = groups
                    .entry(name.to_lowercase())
                    .or_insert_with(|| ProcessGroup {
                        name: name.into(),
                        count: 0,
                        working_set_bytes: 0,
                        cpu_percent: None,
                        io_bytes_per_second: None,
                    });
                group.count += 1;
                group.working_set_bytes += row.WorkingSetSize as u64;
                // SAFETY: These Windows LARGE_INTEGER fields contain signed 64-bit counters.
                let counters = unsafe {
                    Counters {
                        created: *row.CreateTime.QuadPart(),
                        cpu: (*row.UserTime.QuadPart() as u64)
                            .saturating_add(*row.KernelTime.QuadPart() as u64),
                        io: (*row.ReadTransferCount.QuadPart() as u64)
                            .saturating_add(*row.WriteTransferCount.QuadPart() as u64),
                    }
                };
                if let Some((seconds, (cpu, io))) = interval.zip(
                    self.previous
                        .get(&pid)
                        .and_then(|before| counters.since(*before)),
                ) {
                    if logical_processors > 0 {
                        *group.cpu_percent.get_or_insert(0.0) +=
                            cpu as f64 / (seconds * 100_000.0 * f64::from(logical_processors));
                    }
                    *group.io_bytes_per_second.get_or_insert(0.0) += io as f64 / seconds;
                }
                self.current.insert(pid, counters);
            }
            let next = row.NextEntryOffset as usize;
            if next == 0 {
                break;
            }
            if next < size_of::<SYSTEM_PROCESS_INFORMATION>() || next > length - offset {
                self.previous.clear();
                return None;
            }
            offset += next;
        }
        std::mem::swap(&mut self.previous, &mut self.current);
        let mut groups: Vec<_> = groups.into_values().collect();
        for group in &mut groups {
            group.cpu_percent = group.cpu_percent.map(|percent| percent.min(100.0));
        }
        Some(groups)
    }
}

fn read_process_list(buffer: &mut Vec<u64>) -> Option<usize> {
    if buffer.is_empty() {
        buffer.resize(128 * 1024 / size_of::<u64>(), 0);
    }
    loop {
        let capacity = buffer.len() * size_of::<u64>();
        let mut length = 0;
        // SAFETY: The buffer is aligned and writable for capacity bytes.
        let status = unsafe {
            NtQuerySystemInformation(
                SystemProcessInformation,
                buffer.as_mut_ptr().cast(),
                capacity as u32,
                &mut length,
            )
        };
        let length = length as usize;
        if status != STATUS_INFO_LENGTH_MISMATCH {
            return (status == 0 && length <= capacity).then_some(length);
        }
        let needed = capacity.saturating_mul(2).max(length);
        if needed > MAX_BUFFER_BYTES {
            return None;
        }
        buffer.resize(needed.div_ceil(size_of::<u64>()), 0);
    }
}

fn process_name(row: &SYSTEM_PROCESS_INFORMATION, buffer: &[u64], length: usize) -> Option<String> {
    let bytes = row.ImageName.Length as usize;
    let offset = (row.ImageName.Buffer as usize).checked_sub(buffer.as_ptr() as usize)?;
    if bytes == 0 || bytes % 2 != 0 || offset % 2 != 0 || offset.checked_add(bytes)? > length {
        return None;
    }
    // SAFETY: The aligned UTF-16 range fits inside the initialized query buffer.
    let text = unsafe {
        slice::from_raw_parts(
            buffer.as_ptr().cast::<u8>().add(offset).cast::<u16>(),
            bytes / 2,
        )
    };
    Some(String::from_utf16_lossy(text))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reused_pid_does_not_inherit_usage() {
        let before = Counters {
            created: 1,
            cpu: 100,
            io: 100,
        };
        let after = Counters {
            created: 2,
            cpu: 200,
            io: 200,
        };
        assert!(after.since(before).is_none());
    }
}
