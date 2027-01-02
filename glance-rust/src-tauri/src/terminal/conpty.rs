use std::{
    env,
    ffi::{OsStr, OsString},
    io,
    mem::size_of,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
    ptr::{null, null_mut},
};

use super::Shell;
use windows_sys::Win32::{
    Foundation::{HANDLE, INVALID_HANDLE_VALUE},
    System::{
        Console::{COORD, ClosePseudoConsole, CreatePseudoConsole, HPCON, ResizePseudoConsole},
        JobObjects::{
            CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
            SetInformationJobObject,
        },
        SystemInformation::GetSystemDirectoryW,
        Threading::{
            CreateProcessW, DeleteProcThreadAttributeList, EXTENDED_STARTUPINFO_PRESENT,
            InitializeProcThreadAttributeList, LPPROC_THREAD_ATTRIBUTE_LIST,
            PROC_THREAD_ATTRIBUTE_JOB_LIST, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE,
            PROCESS_INFORMATION, STARTF_USESTDHANDLES, STARTUPINFOEXW, UpdateProcThreadAttribute,
        },
    },
};

pub(crate) fn executable(shell: Shell) -> io::Result<(PathBuf, &'static str)> {
    let mut system = [0; 260];
    // SAFETY: The buffer has the advertised writable length.
    let length = unsafe { GetSystemDirectoryW(system.as_mut_ptr(), system.len() as u32) } as usize;
    if length == 0 || length >= system.len() {
        return Err(io::Error::last_os_error());
    }
    let system = PathBuf::from(OsString::from_wide(&system[..length]));
    Ok(match shell {
        Shell::PowerShell => {
            let pwsh = env::var_os("PATH").and_then(|path| {
                env::split_paths(&path)
                    .filter(|directory| directory.is_absolute())
                    .map(|directory| directory.join("pwsh.exe"))
                    .find(|exe| exe.is_file())
            });
            (
                pwsh.unwrap_or_else(|| system.join(r"WindowsPowerShell\v1.0\powershell.exe")),
                " -NoLogo",
            )
        }
        Shell::CommandPrompt => (system.join("cmd.exe"), " /D"),
    })
}

pub(super) fn dimensions(cols: i16, rows: i16) -> io::Result<COORD> {
    if !(2..=500).contains(&cols) || !(1..=300).contains(&rows) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid terminal size",
        ));
    }
    Ok(COORD { X: cols, Y: rows })
}

pub(super) struct Console(HPCON);

impl Console {
    pub(super) fn new(
        size: COORD,
        input: io::PipeReader,
        output: io::PipeWriter,
    ) -> io::Result<Self> {
        let mut handle = 0;
        // SAFETY: Both pipe ends and the output pointer remain valid for the call.
        hresult(unsafe {
            CreatePseudoConsole(
                size,
                input.as_raw_handle(),
                output.as_raw_handle(),
                0,
                &mut handle,
            )
        })?;
        Ok(Self(handle))
    }

    pub(super) fn resize(&self, size: COORD) -> io::Result<()> {
        // SAFETY: The console remains owned for the duration of the call.
        hresult(unsafe { ResizePseudoConsole(self.0, size) })
    }

    pub(super) fn spawn(
        &self,
        shell: Shell,
        job: &OwnedHandle,
        directory: Option<&Path>,
        script: Option<&crate::scripts::Run>,
    ) -> io::Result<OwnedHandle> {
        let (exe, flags) = executable(shell)?;
        let application = wide(exe.as_os_str());
        let mut command_line = OsString::from("\"");
        command_line.push(&exe);
        command_line.push("\"");
        command_line.push(flags);
        if let Some(run) = script {
            command_line.push(run.terminal_args()?);
        } else {
            // Report the working folder via Windows Terminal's OSC 9;9 at each prompt.
            command_line.push(match shell {
                Shell::PowerShell => concat!(
                    " -NoExit -Command \"$global:GlancePrompt = $function:prompt; ",
                    "function global:prompt { $text = & $global:GlancePrompt; ",
                    "if ($PWD.Provider.Name -eq 'FileSystem') { ",
                    "[Console]::Write([char]27 + ']9;9;' + $PWD.ProviderPath + [char]7) }; $text }\""
                ),
                Shell::CommandPrompt => r" /K prompt $E]9;9;$P$E\$P$G",
            });
        }
        let mut command = wide(&command_line);
        let cwd = directory.map(|path| wide(path.as_os_str()));
        let attributes = Attributes::new()?;
        let job_handle = job.as_raw_handle();
        let mut startup = STARTUPINFOEXW::default();
        startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
        // A redirected parent (such as cargo test) must not override ConPTY's stdio.
        startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        startup.StartupInfo.hStdInput = INVALID_HANDLE_VALUE;
        startup.StartupInfo.hStdOutput = INVALID_HANDLE_VALUE;
        startup.StartupInfo.hStdError = INVALID_HANDLE_VALUE;
        startup.lpAttributeList = attributes.ptr;
        let mut process = PROCESS_INFORMATION::default();
        // SAFETY: All pointers refer to live storage; the pseudoconsole attribute takes
        // the handle value directly, and the job attribute takes a HANDLE array.
        unsafe {
            check(UpdateProcThreadAttribute(
                attributes.ptr,
                0,
                PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE as usize,
                self.0 as _,
                size_of::<HPCON>(),
                null_mut(),
                null(),
            ))?;
            check(UpdateProcThreadAttribute(
                attributes.ptr,
                0,
                PROC_THREAD_ATTRIBUTE_JOB_LIST as usize,
                (&job_handle as *const HANDLE).cast(),
                size_of::<HANDLE>(),
                null_mut(),
                null(),
            ))?;
            check(CreateProcessW(
                application.as_ptr(),
                command.as_mut_ptr(),
                null(),
                null(),
                0,
                EXTENDED_STARTUPINFO_PRESENT,
                null(),
                cwd.as_ref().map_or(null(), |value| value.as_ptr()),
                &startup.StartupInfo,
                &mut process,
            ))?;
            drop(OwnedHandle::from_raw_handle(process.hThread));
            Ok(OwnedHandle::from_raw_handle(process.hProcess))
        }
    }
}

impl Drop for Console {
    fn drop(&mut self) {
        // SAFETY: This is the unique owner of the pseudoconsole.
        unsafe { ClosePseudoConsole(self.0) };
    }
}

pub(super) fn create_job() -> io::Result<OwnedHandle> {
    // SAFETY: A null name and security attributes request a private, non-inheritable job.
    let handle = unsafe { CreateJobObjectW(null(), null()) };
    if handle.is_null() {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: The handle came from a successful CreateJobObjectW call.
    let job = unsafe { OwnedHandle::from_raw_handle(handle) };
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    // SAFETY: The information class, buffer type and size match.
    check(unsafe {
        SetInformationJobObject(
            handle,
            JobObjectExtendedLimitInformation,
            (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
    })?;
    Ok(job)
}

struct Attributes {
    ptr: LPPROC_THREAD_ATTRIBUTE_LIST,
    _storage: Vec<usize>,
}

impl Attributes {
    fn new() -> io::Result<Self> {
        let mut bytes = 0;
        // SAFETY: The first call queries the size, then the second uses aligned storage.
        unsafe { InitializeProcThreadAttributeList(null_mut(), 2, 0, &mut bytes) };
        if bytes == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut storage = vec![0; bytes.div_ceil(size_of::<usize>())];
        let ptr = storage.as_mut_ptr().cast();
        check(unsafe { InitializeProcThreadAttributeList(ptr, 2, 0, &mut bytes) })?;
        Ok(Self {
            ptr,
            _storage: storage,
        })
    }
}

impl Drop for Attributes {
    fn drop(&mut self) {
        // SAFETY: Only a successfully initialized list reaches Drop.
        unsafe { DeleteProcThreadAttributeList(self.ptr) };
    }
}

fn wide(value: &OsStr) -> Vec<u16> {
    value.encode_wide().chain([0]).collect()
}

fn check(result: i32) -> io::Result<()> {
    if result == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

fn hresult(result: i32) -> io::Result<()> {
    if result < 0 {
        Err(io::Error::other(windows_core::Error::from_hresult(
            windows_core::HRESULT(result),
        )))
    } else {
        Ok(())
    }
}
