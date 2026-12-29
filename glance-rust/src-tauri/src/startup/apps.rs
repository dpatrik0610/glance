use super::{Kind, Result, StartupItem};
use std::{io::ErrorKind, path::Path, ptr::null_mut, time::SystemTime};
use windows::{
    Win32::{
        System::Com::{
            CLSCTX_INPROC_SERVER, CoCreateInstance, CoTaskMemFree, IPersistFile, STGM_READ,
        },
        UI::Shell::{
            FOLDERID_CommonStartup, FOLDERID_Startup, IShellLinkW, KF_FLAG_DEFAULT,
            SHGetKnownFolderPath, SLGP_RAWPATH, ShellLink,
        },
    },
    core::{GUID, HSTRING, Interface},
};
use winreg::{
    RegKey, RegValue,
    enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, REG_BINARY},
    types::FromRegValue,
};

const CV: &str = r"Software\Microsoft\Windows\CurrentVersion";
const WOW: &str = r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion";

pub(super) struct Approval {
    machine: bool,
    list: &'static str,
    name: String,
}

fn hive(machine: bool) -> RegKey {
    RegKey::predef(if machine {
        HKEY_LOCAL_MACHINE
    } else {
        HKEY_CURRENT_USER
    })
}

pub(crate) fn approved(bytes: &[u8]) -> bool {
    bytes.first().is_none_or(|flag| flag & 1 == 0)
}

fn approval_bytes(enabled: bool) -> Vec<u8> {
    let mut bytes = vec![0; 12];
    bytes[0] = if enabled { 2 } else { 3 };
    if !enabled {
        let unix = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap_or_default();
        let ticks = 116_444_736_000_000_000_u64 + (unix.as_nanos() / 100) as u64;
        bytes[4..].copy_from_slice(&ticks.to_le_bytes());
    }
    bytes
}

impl Approval {
    fn path(&self) -> String {
        format!(r"{CV}\Explorer\StartupApproved\{}", self.list)
    }

    fn enabled(&self) -> Result<bool> {
        match hive(self.machine)
            .open_subkey(self.path())
            .and_then(|key| key.get_raw_value(&self.name))
        {
            Ok(raw) if raw.vtype == REG_BINARY => Ok(approved(&raw.bytes)),
            Ok(_) => Err("Unknown Windows startup approval format.".into()),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(true),
            Err(e) => Err(e.to_string()),
        }
    }

    pub(super) fn set(&self, enabled: bool) -> Result<bool> {
        let value = RegValue {
            bytes: approval_bytes(enabled).into(),
            vtype: REG_BINARY,
        };
        hive(self.machine)
            .create_subkey(self.path())
            .and_then(|(key, _)| key.set_raw_value(&self.name, &value))
            .map_err(|e| e.to_string())?;
        self.enabled()
    }
}

pub(super) fn collect(items: &mut Vec<StartupItem>) {
    for (machine, base, key, list) in [
        (false, CV, "Run", Some("Run")),
        (true, CV, "Run", Some("Run")),
        (true, WOW, "Run", Some("Run32")),
        (false, CV, "RunOnce", None),
        (true, CV, "RunOnce", None),
        (true, WOW, "RunOnce", None),
        (false, CV, r"Policies\Explorer\Run", None),
        (true, CV, r"Policies\Explorer\Run", None),
    ] {
        let path = format!(r"{base}\{key}");
        let Ok(reg) = hive(machine).open_subkey(&path) else {
            continue;
        };
        let prefix = if machine { "HKLM" } else { "HKCU" };
        for (name, value) in reg.enum_values().flatten() {
            if name.is_empty() || name.contains('\0') {
                continue;
            }
            let Ok(command) = String::from_reg_value(&value) else {
                continue;
            };
            let approval = list.map(|list| Approval {
                machine,
                list,
                name: name.clone(),
            });
            let enabled = approval.as_ref().map(Approval::enabled).transpose();
            let mut item = StartupItem::new(
                Kind::Registry,
                name,
                command,
                format!(r"{prefix}\{path}"),
                path.clone(),
                enabled.as_ref().ok().copied().flatten().unwrap_or(true),
            );
            item.can_toggle = approval.is_some() && enabled.is_ok();
            item.approval = approval;
            items.push(item);
        }
    }
    for (machine, id) in [(false, FOLDERID_Startup), (true, FOLDERID_CommonStartup)] {
        let Some(dir) = known_folder(id) else {
            continue;
        };
        let Ok(files) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in files.flatten() {
            let path = entry.path();
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if name.eq_ignore_ascii_case("desktop.ini") || !path.is_file() {
                continue;
            }
            let approval = Approval {
                machine,
                list: "StartupFolder",
                name: name.to_owned(),
            };
            let enabled = approval.enabled();
            let command = if name.to_ascii_lowercase().ends_with(".lnk") {
                shortcut(&path)
            } else {
                None
            }
            .unwrap_or_else(|| format!("\"{}\"", path.display()));
            let mut item = StartupItem::new(
                Kind::Folder,
                path.file_stem()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned(),
                command,
                path.display().to_string(),
                dir.clone(),
                enabled.as_ref().copied().unwrap_or(true),
            );
            if machine {
                item.kind_text.push_str(" · all users");
            }
            item.can_toggle = enabled.is_ok();
            item.approval = Some(approval);
            items.push(item);
        }
    }
}

fn known_folder(id: GUID) -> Option<String> {
    // SAFETY: Release the shell's allocated string after copying it.
    unsafe {
        let ptr = SHGetKnownFolderPath(&id, KF_FLAG_DEFAULT, None).ok()?;
        let path = ptr.to_string().ok();
        CoTaskMemFree(Some(ptr.0.cast()));
        path
    }
}

fn shortcut(path: &Path) -> Option<String> {
    // SAFETY: The worker owns the COM apartment, and GetPath writes only to the supplied buffer.
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
        link.cast::<IPersistFile>()
            .ok()?
            .Load(&HSTRING::from(path), STGM_READ)
            .ok()?;
        let mut buf = vec![0; 32768];
        link.GetPath(&mut buf, null_mut(), SLGP_RAWPATH.0 as u32)
            .ok()?;
        let target = String::from_utf16_lossy(&buf[..buf.iter().position(|v| *v == 0)?]);
        if target.is_empty() {
            return None;
        }
        link.GetArguments(&mut buf).ok()?;
        let args = String::from_utf16_lossy(&buf[..buf.iter().position(|v| *v == 0)?]);
        Some(format!("\"{target}\" {args}").trim_end().to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn matches_explorer_startup_approval_flags() {
        assert!(approved(&[]));
        assert!(approved(&[6]));
        assert!(!approved(&[7]));
        for enabled in [true, false] {
            let bytes = approval_bytes(enabled);
            assert_eq!(bytes.len(), 12);
            assert_eq!(approved(&bytes), enabled);
            assert_eq!(bytes[4..] == [0; 8], enabled);
        }
    }
}
