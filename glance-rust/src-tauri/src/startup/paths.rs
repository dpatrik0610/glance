use std::{path::Path, ptr::null_mut, sync::OnceLock};
use windows::{
    Win32::{
        System::Com::CoTaskMemFree,
        UI::{
            Shell::{SHOpenFolderAndSelectItems, SHParseDisplayName, ShellExecuteW},
            WindowsAndMessaging::SW_SHOWNORMAL,
        },
    },
    core::{HSTRING, PCWSTR},
};
use windows_sys::Win32::Storage::FileSystem::{
    GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW,
};
use windows_sys::Win32::System::{
    Environment::ExpandEnvironmentStringsW, SystemInformation::GetWindowsDirectoryW,
};
use winreg::{RegKey, enums::HKEY_CURRENT_USER};

use super::{Kind, Result, StartupItem};

pub(super) fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}

fn windir() -> &'static str {
    static DIR: OnceLock<String> = OnceLock::new();
    DIR.get_or_init(|| {
        let mut buf = [0; 261];
        // SAFETY: The buffer has the indicated capacity.
        let len = unsafe { GetWindowsDirectoryW(buf.as_mut_ptr(), buf.len() as u32) } as usize;
        buf.get(..len)
            .map(String::from_utf16_lossy)
            .unwrap_or_default()
    })
}

pub(super) fn is_windows(path: &str) -> bool {
    let dir = windir();
    path.get(..dir.len())
        .is_some_and(|s| s.eq_ignore_ascii_case(dir))
        && path.as_bytes().get(dir.len()) == Some(&b'\\')
}

pub(super) fn microsoft_company(path: &str) -> bool {
    let path = wide(path);
    // SAFETY: All version fields are read while their backing buffer is alive.
    unsafe {
        let size = GetFileVersionInfoSizeW(path.as_ptr(), null_mut());
        if size == 0 || size > 4 * 1024 * 1024 {
            return false;
        }
        let mut data = vec![0u8; size as usize];
        let block = data.as_mut_ptr().cast();
        if GetFileVersionInfoW(path.as_ptr(), 0, size, block) == 0 {
            return false;
        }
        let mut field = null_mut();
        let mut count = 0;
        if VerQueryValueW(
            block,
            windows_sys::w!("\\VarFileInfo\\Translation"),
            &mut field,
            &mut count,
        ) == 0
            || count < 4
        {
            return false;
        }
        let [lang, page] = field.cast::<[u16; 2]>().read_unaligned();
        let key = wide(&format!(
            r"\StringFileInfo\{lang:04x}{page:04x}\CompanyName"
        ));
        if VerQueryValueW(block, key.as_ptr(), &mut field, &mut count) == 0 || count < 9 {
            return false;
        }
        let prefix = field.cast::<[u16; 9]>().read_unaligned();
        String::from_utf16_lossy(&prefix).eq_ignore_ascii_case("Microsoft")
    }
}

fn expand(value: &str) -> Option<String> {
    if !value.contains('%') {
        return Some(value.to_owned());
    }
    let input = wide(value);
    let mut buf = vec![0; 32768];
    // SAFETY: Input is terminated, output capacity is in UTF-16 units.
    let len =
        unsafe { ExpandEnvironmentStringsW(input.as_ptr(), buf.as_mut_ptr(), buf.len() as u32) };
    Some(String::from_utf16_lossy(
        buf.get(..len.checked_sub(1)? as usize)?,
    ))
}

pub(super) fn local(path: &str) -> bool {
    matches!(path.as_bytes(), [letter, b':', b'\\', ..] if letter.is_ascii_alphabetic())
        && !path.contains('\0')
        && !path[2..].contains(':')
}

pub(super) fn executable(command: &str) -> Option<String> {
    let mut cmd = expand(command.trim())?.replace('/', "\\");
    let quoted = cmd.starts_with('"');
    if quoted {
        cmd = cmd.get(1..)?.split_once('"')?.0.to_owned();
    }
    if cmd
        .get(..12)
        .is_some_and(|s| s.eq_ignore_ascii_case(r"\SystemRoot\"))
    {
        cmd = format!("{}{}", windir(), &cmd[11..]);
    } else if let Some(path) = cmd.strip_prefix(r"\??\") {
        cmd = path.to_owned();
    } else if cmd
        .get(..9)
        .is_some_and(|s| s.eq_ignore_ascii_case(r"System32\"))
    {
        cmd = format!(r"{}\{cmd}", windir());
    }
    if !local(cmd.split_whitespace().next()?) {
        let name = cmd.split_whitespace().next()?;
        if name.contains(['\\', ':', '\0']) {
            return None;
        }
        let path = format!(r"{}\System32\{name}", windir());
        return existing(&path);
    }
    if quoted {
        return local(&cmd).then_some(cmd);
    }
    for (end, _) in cmd.match_indices(char::is_whitespace) {
        if let Some(path) = existing(&cmd[..end]) {
            return Some(path);
        }
    }
    existing(&cmd).or_else(|| cmd.split_whitespace().next().map(str::to_owned))
}

fn existing(path: &str) -> Option<String> {
    if !local(path) {
        return None;
    }
    if Path::new(path).is_file() {
        return Some(path.to_owned());
    }
    let exe = format!("{path}.exe");
    Path::new(&exe).is_file().then_some(exe)
}

pub(super) fn reveal(path: &str) -> Result<()> {
    if !local(path) || !Path::new(path).is_file() {
        return Err("The file is missing or not a local file.".into());
    }
    let mut id = null_mut();
    // SAFETY: The shell returns an owned item ID. Select the file without executing it.
    unsafe {
        SHParseDisplayName(&HSTRING::from(path), None, &mut id, 0, None)
            .map_err(|e| e.to_string())?;
        let result = SHOpenFolderAndSelectItems(id, None, 0);
        CoTaskMemFree(Some(id.cast()));
        result.map_err(|e| e.to_string())
    }
}

pub(super) fn source(item: &StartupItem) -> Result<()> {
    let target = match item.kind {
        Kind::Registry => {
            let key = item
                .location
                .replace("HKCU\\", "HKEY_CURRENT_USER\\")
                .replace("HKLM\\", "HKEY_LOCAL_MACHINE\\");
            RegKey::predef(HKEY_CURRENT_USER)
                .create_subkey(r"Software\Microsoft\Windows\CurrentVersion\Applets\Regedit")
                .and_then(|(reg, _)| reg.set_value("LastKey", &format!(r"Computer\{key}")))
                .map_err(|e| e.to_string())?;
            "regedit.exe"
        }
        Kind::Folder => return reveal(&item.location),
        Kind::Service => r"System32\services.msc",
        Kind::Task => r"System32\taskschd.msc",
    };
    if windir().is_empty() {
        return Err("Windows directory is unavailable.".into());
    }
    let file = HSTRING::from(format!(r"{}\{target}", windir()));
    // SAFETY: Only fixed system tools are opened, without caller-provided arguments.
    let result = unsafe {
        ShellExecuteW(
            None,
            PCWSTR::null(),
            &file,
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if result.0 as isize <= 32 {
        Err("Windows could not open this management tool.".into())
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_executables_without_using_the_working_directory() {
        for command in [
            r"%windir%\System32\cmd.exe /x",
            r"\SystemRoot\System32\cmd.exe",
            "cmd.exe /c x",
            r"System32\cmd.exe",
        ] {
            assert!(
                executable(command)
                    .unwrap()
                    .eq_ignore_ascii_case(&format!(r"{}\System32\cmd.exe", windir()))
            );
        }
        assert_eq!(
            executable(r#""C:\Program Files\App\a.exe" --min"#).as_deref(),
            Some(r"C:\Program Files\App\a.exe")
        );
        assert_eq!(
            executable(r"C:\Gone\b.exe -x").as_deref(),
            Some(r"C:\Gone\b.exe")
        );
        for command in [
            "",
            r"\\server\share\app.exe",
            r".\relative.exe",
            r"shell:AppsFolder",
        ] {
            assert!(executable(command).is_none());
        }
    }

    #[test]
    fn reads_windows_company_from_version_metadata() {
        assert!(microsoft_company(&format!(
            r"{}\System32\cmd.exe",
            windir()
        )));
    }
}
