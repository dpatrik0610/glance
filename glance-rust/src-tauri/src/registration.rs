use serde::{Deserialize, Serialize};
use std::io::{self, ErrorKind};
use winreg::{
    HKCU, RegKey,
    enums::{KEY_QUERY_VALUE, KEY_SET_VALUE, REG_BINARY},
    transaction::Transaction,
};

const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const APPROVAL: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
const NAME: &str = "GlanceRust";
const MENUS: [&str; 3] = [
    r"Software\Classes\Directory\Background\shell\GlanceRustCli",
    r"Software\Classes\Directory\shell\GlanceRustCli",
    r"Software\Classes\Drive\shell\GlanceRustCli",
];

#[derive(Serialize)]
pub(crate) struct Registration {
    startup: bool,
    explorer: bool,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    Startup,
    Explorer,
}

fn executable() -> io::Result<String> {
    std::env::current_exe()?
        .into_os_string()
        .into_string()
        .map_err(|_| io::Error::other("Glance's executable path is not valid Unicode."))
}

fn command(exe: &str, kind: Kind) -> String {
    match kind {
        Kind::Startup => format!(r#""{exe}" --tray"#),
        // A trailing backslash in a drive root would escape the closing quote.
        Kind::Explorer => format!(r#""{exe}" --cli "%V\.""#),
    }
}

fn optional<T>(result: io::Result<T>) -> io::Result<Option<T>> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn registered(path: &str, name: &str, expected: &str) -> io::Result<bool> {
    let value = optional(
        HKCU.open_subkey(path)
            .and_then(|key| key.get_value::<String, _>(name)),
    )?;
    Ok(value.as_deref() == Some(expected))
}

fn approved(key: &RegKey) -> io::Result<bool> {
    match optional(key.get_raw_value(NAME))? {
        None => Ok(true),
        Some(value) if value.vtype == REG_BINARY => Ok(crate::startup::approved(&value.bytes)),
        Some(_) => Err(io::Error::other("Unknown Windows startup approval format.")),
    }
}

pub(crate) fn starts_with_windows() -> bool {
    status().is_ok_and(|registration| registration.startup)
}

fn status() -> io::Result<Registration> {
    let exe = executable()?;
    let mut startup = registered(RUN, NAME, &command(&exe, Kind::Startup))?;
    if startup && let Some(key) = optional(HKCU.open_subkey(APPROVAL))? {
        startup = approved(&key)?;
    }
    let cli = command(&exe, Kind::Explorer);
    let mut explorer = true;
    for menu in MENUS {
        explorer &= registered(&format!(r"{menu}\command"), "", &cli)?;
    }
    Ok(Registration { startup, explorer })
}

fn set_startup(tx: &Transaction, command: &str, enabled: bool) -> io::Result<()> {
    if enabled {
        if command.encode_utf16().count() > 260 {
            return Err(io::Error::other(
                "The Glance path is too long for Windows sign-in.",
            ));
        }
        let (key, _) = HKCU.create_subkey_transacted(RUN, tx)?;
        key.set_value(NAME, &command)?;
        // A prior disable in Task Manager survives removal of the Run value.
        if let Some(approval) = optional(HKCU.open_subkey_transacted_with_flags(
            APPROVAL,
            tx,
            KEY_QUERY_VALUE | KEY_SET_VALUE,
        ))? && !approved(&approval)?
        {
            approval.delete_value(NAME)?;
        }
    } else if let Some(key) =
        optional(HKCU.open_subkey_transacted_with_flags(RUN, tx, KEY_SET_VALUE))?
    {
        optional(key.delete_value(NAME))?;
    }
    Ok(())
}

fn set_explorer(tx: &Transaction, exe: &str, command: &str, enabled: bool) -> io::Result<()> {
    for menu in MENUS {
        let path = format!(r"{menu}\command");
        if enabled {
            let (key, _) = HKCU.create_subkey_transacted(menu, tx)?;
            key.set_value("", &"Open CLI")?;
            key.set_value("Icon", &format!(r#""{exe}",0"#))?;
            HKCU.create_subkey_transacted(path, tx)?
                .0
                .set_value("", &command)?;
        } else {
            optional(HKCU.delete_subkey_transacted(path, tx))?;
            optional(HKCU.delete_subkey_transacted(menu, tx))?;
        }
    }
    Ok(())
}

fn apply(kind: Kind, enabled: bool) -> io::Result<Registration> {
    let exe = executable()?;
    let command = command(&exe, kind);
    let tx = Transaction::new()?;
    match kind {
        Kind::Startup => set_startup(&tx, &command, enabled)?,
        Kind::Explorer => set_explorer(&tx, &exe, &command, enabled)?,
    }
    tx.commit()?;
    status()
}

#[tauri::command]
pub(crate) fn registration_status() -> Result<Registration, String> {
    status().map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn registration_set(kind: Kind, enabled: bool) -> Result<Registration, String> {
    apply(kind, enabled).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn commands_quote_paths_and_keep_drive_roots_in_one_argument() {
        let exe = r"C:\Program Files\Glance Rust\Glance.exe";
        assert_eq!(
            command(exe, Kind::Startup),
            r#""C:\Program Files\Glance Rust\Glance.exe" --tray"#
        );
        for dir in [r"D:\", r"C:\Users\Me\My Files"] {
            let line = command(exe, Kind::Explorer).replace("%V", dir);
            assert_eq!(line, format!(r#""{exe}" --cli "{dir}\.""#));
        }
    }
}
