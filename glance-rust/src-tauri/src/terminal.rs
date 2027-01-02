mod conpty;
pub(crate) use conpty::executable;

use std::{
    collections::HashMap,
    io::{self, Read, Write},
    os::windows::io::{AsRawHandle, OwnedHandle},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
    thread,
};

use conpty::{Console, create_job, dimensions};
use serde::{Deserialize, Serialize};
use tauri::{
    Manager, State, Webview,
    async_runtime::{self, Receiver, channel},
    ipc::Response,
    webview::{PageLoadEvent, PageLoadPayload},
};
use windows_sys::Win32::System::{
    Console::COORD,
    JobObjects::TerminateJobObject,
    Threading::{INFINITE, WaitForSingleObject},
};

const TAB_LIMIT: usize = 8;
const CHUNK_SIZE: usize = 16 * 1024;
type Output = async_runtime::Mutex<Receiver<Result<Vec<u8>, String>>>;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Shell {
    PowerShell,
    CommandPrompt,
}

#[derive(Default)]
pub(crate) struct Sessions(Mutex<Registry>);

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TerminalRequest {
    #[serde(rename = "target")]
    pub directory: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub script_id: Option<String>,
}

#[derive(Default)]
struct Registry {
    pending: Vec<TerminalRequest>,
    next_id: u32,
    live: HashMap<u32, Session>,
}

impl Sessions {
    pub(crate) fn queue_cli(&self, args: impl IntoIterator<Item = String>) -> bool {
        let mut args = args.into_iter();
        if !args.any(|arg| arg == "--cli") {
            return false;
        }
        let Some(mut directory) = args.next() else {
            return false;
        };
        // A quoted drive root can arrive as C:" after Windows argument parsing.
        if directory.ends_with(":\"") {
            directory.pop();
            directory.push('\\');
        }
        if !Path::new(&directory).is_absolute() || directory.contains('\0') {
            return false;
        }
        self.queue_terminal(TerminalRequest {
            directory,
            ..Default::default()
        })
    }

    pub(crate) fn queue_terminal(&self, request: TerminalRequest) -> bool {
        let mut registry = lock(&self.0);
        if registry.pending.len() >= TAB_LIMIT {
            return false;
        }
        registry.pending.push(request);
        true
    }
}

#[tauri::command]
pub(crate) fn terminal_requests(sessions: State<'_, Sessions>) -> Vec<TerminalRequest> {
    std::mem::take(&mut lock(&sessions.0).pending)
}

struct Session {
    output: Arc<Output>,
    job: Arc<OwnedHandle>,
    console: Arc<Mutex<Option<Console>>>,
    input: Arc<Mutex<io::PipeWriter>>,
}

impl Session {
    fn open(
        shell: Shell,
        size: COORD,
        cwd: Option<&Path>,
        script: Option<crate::scripts::Run>,
    ) -> io::Result<Self> {
        let job = Arc::new(create_job()?);
        let (console_input, input) = io::pipe()?;
        let (mut output, console_output) = io::pipe()?;
        let (sender, receiver) = channel(8);
        // Windows can wait for the output pipe to drain when closing a pseudoconsole.
        thread::Builder::new()
            .name("terminal-output".into())
            .spawn(move || {
                let mut buffer = [0; CHUNK_SIZE];
                loop {
                    match output.read(&mut buffer) {
                        Ok(0) => break,
                        Ok(size) => {
                            if sender.blocking_send(Ok(buffer[..size].to_vec())).is_err() {
                                // Keep draining until ConPTY finishes closing.
                                let _ = io::copy(&mut output, &mut io::sink());
                                break;
                            }
                        }
                        Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                        Err(error) => {
                            let _ = sender.blocking_send(Err(error.to_string()));
                            break;
                        }
                    }
                }
            })?;

        let console = Console::new(size, console_input, console_output)?;
        let process = console.spawn(shell, &job, cwd, script.as_ref())?;
        let session = Self {
            job,
            console: Arc::new(Mutex::new(Some(console))),
            input: Arc::new(Mutex::new(input)),
            output: Arc::new(async_runtime::Mutex::new(receiver)),
        };
        let job = Arc::clone(&session.job);
        let console = Arc::clone(&session.console);
        thread::Builder::new()
            .name("terminal-exit".into())
            .spawn(move || {
                // SAFETY: The wait owns the process handle and the job stays alive.
                unsafe {
                    WaitForSingleObject(process.as_raw_handle(), INFINITE);
                    TerminateJobObject(job.as_raw_handle(), 0);
                }
                drop(script);
                let console = lock(&console).take();
                drop(console);
            })?;
        Ok(session)
    }

    fn stop(&self) -> io::Result<()> {
        // SAFETY: Each session owns a private job that contains its process tree.
        if unsafe { TerminateJobObject(self.job.as_raw_handle(), 0) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

pub(crate) fn page_load(webview: &Webview, payload: &PageLoadPayload<'_>) {
    if webview.label() == "main" && payload.event() == PageLoadEvent::Started {
        lock(&webview.state::<Sessions>().0).live.clear();
    }
}

#[tauri::command]
pub(crate) async fn terminal_open(
    window: tauri::WebviewWindow,
    script_id: Option<String>,
    powershell: Option<String>,
    profile: Shell,
    cols: i16,
    rows: i16,
    directory: Option<String>,
) -> Result<u32, String> {
    let size = dimensions(cols, rows).map_err(|error| error.to_string())?;
    async_runtime::spawn_blocking(move || {
        let app = window.app_handle();
        let script = match (script_id, powershell) {
            (Some(id), None) => Some(crate::scripts::terminal_run(&window, &id)?),
            (None, Some(code))
                if window.label() == "main" && crate::scripts::valid_command(&code) =>
            {
                Some(
                    crate::scripts::Run::prepare(crate::scripts::Language::Ps1, &code, None)
                        .map_err(|e| e.to_string())?,
                )
            }
            (None, None) => None,
            _ => return Err("Invalid terminal command.".into()),
        };
        let profile = if script.is_some() {
            Shell::PowerShell
        } else {
            profile
        };
        let cwd = match directory {
            Some(directory) => Some(existing_directory(directory)?),
            None => std::env::var_os("USERPROFILE")
                .map(PathBuf::from)
                .filter(|path| path.is_absolute() && path.is_dir()),
        };
        let state = app.state::<Sessions>();
        let mut registry = lock(&state.0);
        if registry.live.len() >= TAB_LIMIT {
            return Err(format!(
                "Close a terminal tab before opening another. The limit is {TAB_LIMIT}."
            ));
        }
        let session = Session::open(profile, size, cwd.as_deref(), script)
            .map_err(|error| error.to_string())?;
        registry.next_id += 1;
        let id = registry.next_id;
        registry.live.insert(id, session);
        Ok(id)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn existing_directory(directory: String) -> Result<PathBuf, String> {
    let path = PathBuf::from(directory);
    if path.is_absolute() && path.is_dir() {
        Ok(path)
    } else {
        Err("Enter the full path to an existing folder.".into())
    }
}

#[tauri::command]
pub(crate) async fn terminal_validate_directory(directory: String) -> Result<(), String> {
    async_runtime::spawn_blocking(move || existing_directory(directory).map(drop))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn terminal_read(
    sessions: State<'_, Sessions>,
    id: u32,
) -> Result<Response, String> {
    let output = lock(&sessions.0)
        .live
        .get(&id)
        .map(|session| Arc::clone(&session.output));
    let Some(output) = output else {
        return Ok(Response::new(Vec::<u8>::new()));
    };
    match output.lock().await.recv().await {
        Some(Ok(bytes)) => Ok(Response::new(bytes)),
        result => {
            lock(&sessions.0).live.remove(&id);
            result
                .transpose()
                .map(|bytes| Response::new(bytes.unwrap_or_default()))
        }
    }
}

#[tauri::command]
pub(crate) async fn terminal_write(
    sessions: State<'_, Sessions>,
    id: u32,
    data: String,
) -> Result<(), String> {
    if data.len() > CHUNK_SIZE {
        return Err("Terminal input exceeds the chunk limit.".into());
    }
    let input = lock(&sessions.0)
        .live
        .get(&id)
        .map(|session| Arc::clone(&session.input));
    if let Some(input) = input {
        async_runtime::spawn_blocking(move || lock(&input).write_all(data.as_bytes()))
            .await
            .map_err(|error| error.to_string())?
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn terminal_resize(
    sessions: State<'_, Sessions>,
    id: u32,
    cols: i16,
    rows: i16,
) -> Result<(), String> {
    let size = dimensions(cols, rows).map_err(|error| error.to_string())?;
    let console = lock(&sessions.0)
        .live
        .get(&id)
        .map(|session| Arc::clone(&session.console));
    if let Some(console) = console {
        async_runtime::spawn_blocking(move || {
            lock(&console)
                .as_ref()
                .map_or(Ok(()), |console| console.resize(size))
        })
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn terminal_close(sessions: State<'_, Sessions>, id: u32) -> Result<(), String> {
    let mut registry = lock(&sessions.0);
    if let Some(session) = registry.live.get(&id) {
        session.stop().map_err(|error| error.to_string())?;
        registry.live.remove(&id);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    #[test]
    fn explorer_requests_keep_absolute_folders_in_order() {
        let sessions = Sessions::default();
        for path in [r"C:\Folder with spaces", "D:\""] {
            assert!(sessions.queue_cli(["--cli".into(), path.into()]));
        }
        assert!(!sessions.queue_cli(["--cli".into(), ".".into()]));
        assert!(!sessions.queue_cli(["--tray".into()]));
        assert_eq!(
            lock(&sessions.0)
                .pending
                .iter()
                .map(|r| r.directory.as_str())
                .collect::<Vec<_>>(),
            [r"C:\Folder with spaces", "D:\\"]
        );
    }

    #[test]
    fn starting_folder_requires_an_existing_absolute_directory() {
        let current = std::env::current_dir().unwrap();
        assert!(existing_directory(current.to_string_lossy().into_owned()).is_ok());
        assert!(existing_directory(".".into()).is_err());
        assert!(
            existing_directory(current.join("Cargo.toml").to_string_lossy().into_owned()).is_err()
        );
    }

    #[test]
    fn command_prompt_round_trip_and_exit() {
        let session = Session::open(
            Shell::CommandPrompt,
            dimensions(80, 24).unwrap(),
            None,
            None,
        )
        .unwrap();
        lock(&session.console)
            .as_ref()
            .unwrap()
            .resize(dimensions(100, 30).unwrap())
            .unwrap();
        lock(&session.input)
            .write_all(b"echo GLANCE_%OS%\rexit\r")
            .unwrap();

        assert_output(session, "glance_windows_nt");
    }

    #[test]
    fn prompts_report_changed_directories() {
        let windows = std::env::var("SystemRoot").unwrap();
        for shell in [Shell::CommandPrompt, Shell::PowerShell] {
            let session = Session::open(
                shell,
                dimensions(100, 30).unwrap(),
                Some(Path::new(&windows)),
                None,
            )
            .unwrap();
            lock(&session.input)
                .write_all(b"cd System32\rexit\r")
                .unwrap();
            assert_output(
                session,
                &format!("\x1b]9;9;{windows}\\System32").to_ascii_lowercase(),
            );
        }
    }

    #[test]
    fn powershell_runs_script_in_terminal() {
        let run = crate::scripts::Run::prepare(
            crate::scripts::Language::Ps1,
            "$message = 'glance-script-'\nWrite-Output ($message + 'ok')\n[Environment]::Exit(0)",
            None,
        )
        .unwrap();
        let session = Session::open(
            Shell::PowerShell,
            dimensions(100, 30).unwrap(),
            None,
            Some(run),
        )
        .unwrap();
        assert_output(session, "glance-script-ok");
    }

    fn assert_output(session: Session, expected: &str) {
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut output = session.output.try_lock().unwrap();
        let mut bytes = Vec::new();
        let mut closed = false;
        while Instant::now() < deadline {
            match output.try_recv() {
                Ok(chunk) => bytes.extend(chunk.unwrap()),
                Err(_) if output.is_closed() => {
                    closed = true;
                    break;
                }
                Err(_) => thread::sleep(Duration::from_millis(10)),
            }
        }
        assert!(closed, "The output pipe stayed open after the shell exited");
        let rendered = String::from_utf8_lossy(&bytes).to_ascii_lowercase();
        assert!(rendered.contains(expected), "{rendered}");
    }
}
