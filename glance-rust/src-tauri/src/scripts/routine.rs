use super::{Script, Scripts, background, finish_report};
use crate::{
    developer::open_target,
    terminal::{Sessions, TerminalRequest},
};
use serde::{Deserialize, Serialize};
use std::path::Path;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub(super) enum Step {
    Folder { target: String },
    Terminal(TerminalRequest),
    App { target: String },
    Website { target: String },
    Spotify { target: String },
    Script { target: String },
}

pub(super) fn spotify_available() -> bool {
    use windows::Win32::UI::Shell::{
        ASSOCF_IS_PROTOCOL, ASSOCSTR_FRIENDLYAPPNAME, AssocQueryStringW,
    };
    let mut length = 0;
    // SAFETY: Query only the required buffer size for the registered protocol handler.
    unsafe {
        AssocQueryStringW(
            ASSOCF_IS_PROTOCOL,
            ASSOCSTR_FRIENDLYAPPNAME,
            windows::core::w!("spotify"),
            windows::core::w!("open"),
            None,
            &mut length,
        )
        .is_ok()
            && length > 0
    }
}

fn spotify_uri(input: &str) -> Result<String, &'static str> {
    const INVALID: &str = "Paste a Spotify track, album or playlist link or URI.";
    let input = input.trim();
    let url;
    let (kind, id) = if let Some(uri) = input.strip_prefix("spotify:") {
        uri.split_once(':').ok_or(INVALID)?
    } else {
        url = tauri::Url::parse(input).map_err(|_| INVALID)?;
        if url.scheme() != "https"
            || url.host_str() != Some("open.spotify.com")
            || !url.username().is_empty()
            || url.password().is_some()
            || url.port().is_some()
        {
            return Err(INVALID);
        }
        let path = url.path().trim_matches('/');
        let path = if path.starts_with("intl-") {
            path.split_once('/').ok_or(INVALID)?.1
        } else {
            path
        };
        path.split_once('/').ok_or(INVALID)?
    };
    if !matches!(kind, "track" | "playlist" | "album")
        || id.len() != 22
        || !id.bytes().all(|b| b.is_ascii_alphanumeric())
    {
        return Err(INVALID);
    }
    Ok(format!("spotify:{kind}:{id}?autoplay=1"))
}

pub(crate) fn valid_command(code: &str) -> bool {
    !code.trim().is_empty() && code.len() <= 32768 && !code.contains('\0')
}

impl Step {
    fn target(&self) -> &str {
        match self {
            Self::Folder { target: t }
            | Self::Terminal(TerminalRequest { directory: t, .. })
            | Self::App { target: t }
            | Self::Website { target: t }
            | Self::Spotify { target: t }
            | Self::Script { target: t } => t,
        }
    }

    pub(super) fn script_id(&self) -> Option<&str> {
        match self {
            Self::Script { target } => Some(target),
            Self::Terminal(request) => request.script_id.as_deref(),
            _ => None,
        }
    }

    pub(super) fn validate(&self) -> Result<(), String> {
        let target = self.target();
        if target.len() > 32767 || target.contains('\0') {
            return Err("Invalid step target.".into());
        }
        if self
            .script_id()
            .is_some_and(|id| id.is_empty() || id.len() > 64 || id.contains('\0'))
        {
            return Err("Choose a saved script.".into());
        }
        let path = Path::new(target);
        match self {
            Self::Script { .. } => {}
            Self::Spotify { target } => {
                spotify_uri(target)?;
            }
            Self::Terminal(request)
                if request
                    .command
                    .as_ref()
                    .is_some_and(|code| request.script_id.is_some() || !valid_command(code)) =>
            {
                return Err(
                    "Enter PowerShell commands up to 32 KiB or choose a saved script.".into(),
                );
            }
            Self::Website { .. } => {
                let url = tauri::Url::parse(target).map_err(|_| "Enter a website address.")?;
                if !matches!(url.scheme(), "http" | "https")
                    || !url.has_host()
                    || !url.username().is_empty()
                    || url.password().is_some()
                {
                    return Err("Use an HTTP or HTTPS address without credentials.".into());
                }
            }
            _ if !path.is_absolute() => return Err("Choose an absolute path.".into()),
            Self::App { .. }
                if !path
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("exe")) =>
            {
                return Err("Choose an application (.exe).".into());
            }
            _ => {}
        }
        Ok(())
    }

    fn launch(&self, app: &AppHandle) -> Result<String, String> {
        let path = Path::new(self.target());
        match self {
            Self::Spotify { target } => {
                let uri = spotify_uri(target)?;
                if !spotify_available() {
                    return Err("Spotify desktop is unavailable.".into());
                }
                open_target(&uri).map_err(|_| "Could not open Spotify desktop.")?;
                Ok("Spotify playback requested".into())
            }
            Self::Script { target: id } => {
                let state = app.state::<Scripts>();
                let script = {
                    let mut store = state.library.lock().map_err(|e| e.to_string())?;
                    let lib = store.as_mut().map_err(|e| e.clone())?;
                    let script = lib.code_script(id)?;
                    if lib.running(id) {
                        return Err(format!("Already running · {}", script.name));
                    }
                    let script = script.clone();
                    lib.start_report(id);
                    script
                };
                let _ = app.emit_to("main", "scripts-changed", ());
                let result = script.execute_code();
                let failed = result.1;
                finish_report(app, id, result);
                if failed {
                    return Err(format!("Failed · {}", script.name));
                }
                Ok(format!("Finished · {}", script.name))
            }
            Self::Folder { .. } | Self::Terminal(_) if !path.is_dir() => {
                Err(format!("Folder unavailable · {}", self.target()))
            }
            Self::Terminal(request) => {
                let directory = &request.directory;
                if !app.state::<Sessions>().queue_terminal(request.clone()) {
                    return Err("Terminal queue full".into());
                }
                app.emit_to("main", "glance-cli", ())
                    .map_err(|e| e.to_string())?;
                Ok(format!("Terminal requested · {directory}"))
            }
            Self::App { .. } if !path.is_file() => {
                Err(format!("Application unavailable · {}", self.target()))
            }
            _ => {
                open_target(self.target())?;
                Ok(format!("Opened · {}", self.target()))
            }
        }
    }
}

impl Script {
    pub(super) fn execute(&self, app: &AppHandle) -> (String, bool) {
        let Some(steps) = &self.steps else {
            return self.execute_code();
        };
        let mut lines = Vec::new();
        let mut warning = false;
        for (index, step) in steps.iter().enumerate() {
            let message = match step.launch(app) {
                Ok(status) => status,
                Err(error) => {
                    warning = true;
                    error
                }
            };
            lines.push(format!("{}. {message}", index + 1));
        }
        (lines.join("\n"), warning)
    }

    fn execute_code(&self) -> (String, bool) {
        let mut lines = Vec::new();
        let mut warning = false;
        let home;
        let directories = if self.directories.is_empty() {
            let Some(dir) = std::env::home_dir() else {
                return ("Home folder unavailable".into(), true);
            };
            home = [dir];
            &home[..]
        } else {
            &self.directories[..]
        };
        for dir in directories {
            lines.push(dir.display().to_string());
            match self.prepare().and_then(|run| background(run, dir)) {
                Ok((output, failed)) => {
                    warning |= failed;
                    lines.push(output);
                }
                Err(error) => {
                    warning = true;
                    lines.push(error.to_string());
                }
            }
        }
        (lines.join("\n"), warning)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spotify_only_launches_supported_content() {
        let id = "0123456789abcdefghijKL";
        for kind in ["playlist", "track", "album"] {
            let uri = format!("spotify:{kind}:{id}");
            for input in [
                uri.clone(),
                format!("https://open.spotify.com/{kind}/{id}?si=share"),
                format!("https://open.spotify.com/intl-de/{kind}/{id}/"),
            ] {
                assert_eq!(spotify_uri(&input).unwrap(), format!("{uri}?autoplay=1"));
            }
        }
        for input in [
            format!("https://open.spotify.com.example.org/track/{id}"),
            format!("spotify:artist:{id}"),
            format!("spotify:track:{id}:extra"),
            "spotify:playlist:invalid".into(),
        ] {
            assert!(spotify_uri(&input).is_err());
        }
    }

    #[test]
    fn terminal_startup_round_trips_and_rejects_conflicting_actions() {
        let mut data = serde_json::json!({"kind":"terminal","target":r"C:\work"});
        for field in [None, Some("command"), Some("scriptId")] {
            if let Some(key) = field {
                data[key] = "test".into();
            }
            let step: Step = serde_json::from_value(data.clone()).unwrap();
            step.validate().unwrap();
            assert_eq!(step.script_id(), data["scriptId"].as_str());
            assert_eq!(serde_json::to_value(step).unwrap(), data);
            data.as_object_mut().unwrap().remove("command");
        }
        data["command"] = "dir".into();
        let step: Step = serde_json::from_value(data).unwrap();
        assert!(step.validate().is_err());
    }

    #[test]
    fn runs_once_in_each_selected_folder() {
        let root = tempfile::tempdir().unwrap();
        let mut script: Script = serde_json::from_str(
            r#"{"id":"a","name":"test","code":"Get-Content -LiteralPath .\\marker","schedule":{"kind":"manual"}}"#,
        ).unwrap();
        for name in ["first folder", "second"] {
            let path = root.path().join(name);
            std::fs::create_dir(&path).unwrap();
            std::fs::write(path.join("marker"), format!("read-{name}")).unwrap();
            script.directories.push(path);
        }
        let (output, failed) = script.execute_code();
        assert!(!failed, "{output}");
        assert_eq!(output.matches("read-first folder").count(), 1);
        assert_eq!(output.matches("read-second").count(), 1);
    }

    #[test]
    fn restricts_step_targets() {
        assert!(
            Step::Website {
                target: "https://example.org".into()
            }
            .validate()
            .is_ok()
        );
        assert!(
            Step::Website {
                target: "file:///C:/test.exe".into()
            }
            .validate()
            .is_err()
        );
        assert!(
            Step::Terminal(TerminalRequest {
                directory: "relative".into(),
                ..Default::default()
            })
            .validate()
            .is_err()
        );
        assert!(
            Step::App {
                target: r"C:\test.bat".into()
            }
            .validate()
            .is_err()
        );
        assert!(
            Step::App {
                target: r"C:\Program Files\App.exe".into()
            }
            .validate()
            .is_ok()
        );
    }
}
