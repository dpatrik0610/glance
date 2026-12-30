use crate::terminal::{Shell, executable};
use serde::{Deserialize, Serialize};
use std::{
    env,
    ffi::OsString,
    io::{self, Write},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::Command,
};
use tempfile::TempPath;

#[derive(Clone, Copy, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Language {
    #[default]
    Ps1,
    Bat,
    Cmd,
    Py,
    Js,
    Ts,
    Ahk,
    Sql,
}

fn find(tool: &str, names: &[&str]) -> io::Result<PathBuf> {
    let path = env::var_os("PATH").unwrap_or_default();
    for name in names {
        if let Some(exe) = env::split_paths(&path)
            .filter(|dir| dir.is_absolute())
            .map(|dir| dir.join(name))
            .find(|exe| {
                exe.is_file()
                    && !(exe.ends_with(r"WindowsApps\python.exe")
                        && exe.metadata().is_ok_and(|m| m.len() == 0))
            })
        {
            return Ok(exe);
        }
    }
    Err(io::Error::new(
        io::ErrorKind::NotFound,
        format!(
            "{tool} was not found. Install {tool} and add {} to PATH, then restart Glance.",
            names.join(" or ")
        ),
    ))
}

fn autohotkey() -> io::Result<PathBuf> {
    for base in ["ProgramFiles", "LOCALAPPDATA"]
        .into_iter()
        .filter_map(env::var_os)
    {
        for dir in [r"AutoHotkey\v2", r"Programs\AutoHotkey\v2"] {
            let path = PathBuf::from(&base).join(dir).join("AutoHotkey.exe");
            if path.is_file() {
                return Ok(path);
            }
        }
    }
    find("AutoHotkey v2", &["AutoHotkey64.exe", "AutoHotkey.exe"])
}

pub(crate) struct Run {
    file: TempPath,
    runtime: Option<Command>,
}

impl Run {
    pub(crate) fn prepare(
        language: Language,
        code: &str,
        database: Option<&Path>,
    ) -> io::Result<Self> {
        use Language::*;
        let suffix = match language {
            Ps1 => ".ps1",
            Bat => ".bat",
            Cmd => ".cmd",
            Py => ".py",
            Js => ".js",
            Ts => ".ts",
            Ahk => ".ahk",
            Sql => ".sql",
        };
        let mut file = tempfile::Builder::new().suffix(suffix).tempfile()?;
        match language {
            Ps1 | Ahk => file.write_all(b"\xef\xbb\xbf")?,
            Sql => file.write_all(b".headers on\n")?,
            _ => {}
        }
        if matches!(language, Bat | Cmd) {
            file.write_all(code.replace("\r\n", "\n").replace('\n', "\r\n").as_bytes())?;
        } else {
            file.write_all(code.as_bytes())?;
        }
        let file = file.into_temp_path();
        let runtime = match language {
            Ps1 | Bat | Cmd => None,
            Py => {
                let mut cmd = Command::new(find("Python 3", &["python.exe", "py.exe"])?);
                cmd.args(["-X", "utf8"]).arg(&file);
                Some(cmd)
            }
            Js | Ts => {
                let mut cmd = Command::new(find("Bun", &["bun.exe"])?);
                cmd.arg("--no-install").arg(&file);
                Some(cmd)
            }
            Ahk => {
                let mut cmd = Command::new(autohotkey()?);
                cmd.arg("/ErrorStdOut").arg(&file);
                Some(cmd)
            }
            Sql => {
                if let Some(db) = database
                    && (!db.is_absolute() || !db.is_file())
                {
                    return Err(io::Error::other(
                        "SQLite database unavailable. Choose an existing file.",
                    ));
                }
                let mut cmd = Command::new(find("SQLite CLI", &["sqlite3.exe"])?);
                cmd.args(["-batch", "-bail", "-init"])
                    .arg(&file)
                    .arg(database.unwrap_or(Path::new(":memory:")))
                    .arg(".quit");
                Some(cmd)
            }
        };
        Ok(Self { file, runtime })
    }

    fn powershell(&self) -> bool {
        self.file.extension().is_some_and(|ext| ext == "ps1")
    }

    pub(super) fn background_command(&mut self) -> io::Result<Command> {
        if let Some(cmd) = self.runtime.take() {
            return Ok(cmd);
        }
        if self.powershell() {
            let mut cmd = Command::new(executable(Shell::PowerShell)?.0);
            cmd.args(["-NoLogo", "-NoProfile", "-NonInteractive", "-File"])
                .arg(&self.file);
            return Ok(cmd);
        }
        let mut cmd = Command::new(executable(Shell::CommandPrompt)?.0);
        cmd.env("GLANCE_BATCH", &self.file)
            .args(["/D", "/V:OFF", "/S", "/C"])
            .raw_arg(r#"""%GLANCE_BATCH%"""#);
        Ok(cmd)
    }

    pub(crate) fn terminal_args(&self) -> io::Result<OsString> {
        let mut args = OsString::from(" -NoProfile -NoExit");
        if self.powershell() {
            args.push(" -File \"");
            args.push(&self.file);
        } else {
            args.push(" -Command \"&");
            let mut literal = |value: &std::ffi::OsStr| -> io::Result<()> {
                let value = value
                    .to_str()
                    .ok_or_else(|| io::Error::other("Invalid runtime path."))?;
                if value.contains([
                    '"', '\r', '\n', '\u{2018}', '\u{2019}', '\u{201a}', '\u{201b}',
                ]) {
                    return Err(io::Error::other(
                        "Unsupported quote in runtime or database path.",
                    ));
                }
                args.push(format!(" '{}'", value.replace('\'', "''")));
                Ok(())
            };
            if let Some(cmd) = &self.runtime {
                literal(cmd.get_program())?;
                for arg in cmd.get_args() {
                    literal(arg)?;
                }
                args.push(" | Out-Default");
            } else {
                literal(self.file.as_os_str())?;
            }
        }
        args.push("\"");
        Ok(args)
    }
}
