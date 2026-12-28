use super::{Kind, Result, StartupItem, paths::wide};
use std::{
    io,
    ptr::{null, null_mut},
    time::{Duration, Instant},
};
use windows_sys::Win32::System::Services::{
    ChangeServiceConfigW, CloseServiceHandle, ControlService, OpenSCManagerW, OpenServiceW,
    QueryServiceStatus, SC_HANDLE, SC_MANAGER_CONNECT, SERVICE_ACCEPT_STOP, SERVICE_AUTO_START,
    SERVICE_CHANGE_CONFIG, SERVICE_CONTROL_STOP, SERVICE_DEMAND_START, SERVICE_DISABLED,
    SERVICE_NO_CHANGE, SERVICE_QUERY_STATUS, SERVICE_RUNNING, SERVICE_STATUS, SERVICE_STOP,
    SERVICE_STOPPED, SERVICE_WIN32,
};
use winreg::{
    RegKey,
    enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE},
};

const SERVICES: &str = r"SYSTEM\CurrentControlSet\Services";
const MODES: &str = r"Software\GlanceRust\StartupServiceModes";

struct Handle(SC_HANDLE);

impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY: Each successful SCM open is owned by one guard.
        unsafe { CloseServiceHandle(self.0) };
    }
}

impl Handle {
    fn manager() -> Result<Self> {
        // SAFETY: Null parameters select the local active service database.
        let handle = unsafe { OpenSCManagerW(null(), null(), SC_MANAGER_CONNECT) };
        if handle.is_null() {
            return Err(io::Error::last_os_error().to_string());
        }
        Ok(Self(handle))
    }

    fn service(&self, name: &str, access: u32) -> Result<Self> {
        // SAFETY: The handle is live and name is a terminated local service name.
        let handle = unsafe { OpenServiceW(self.0, wide(name).as_ptr(), access) };
        if handle.is_null() {
            return Err(io::Error::last_os_error().to_string());
        }
        Ok(Self(handle))
    }

    fn status(&self) -> Result<SERVICE_STATUS> {
        let mut status = SERVICE_STATUS::default();
        // SAFETY: The service handle is live and status is writable.
        if unsafe { QueryServiceStatus(self.0, &mut status) } == 0 {
            return Err(io::Error::last_os_error().to_string());
        }
        Ok(status)
    }
}

pub(super) fn collect(items: &mut Vec<StartupItem>) -> Result<()> {
    let manager = Handle::manager()?;
    let root = RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey(SERVICES)
        .map_err(|e| e.to_string())?;
    for name in root.enum_keys().flatten() {
        let Ok(key) = root.open_subkey(&name) else {
            continue;
        };
        if key.get_value::<u32, _>("Type").unwrap_or_default() & SERVICE_WIN32 == 0 {
            continue;
        }
        let Ok(start) = key.get_value::<u32, _>("Start") else {
            continue;
        };
        let mode = match start {
            SERVICE_AUTO_START if key.get_value::<u32, _>("DelayedAutostart").ok() == Some(1) => {
                "Automatic (delayed)"
            }
            SERVICE_AUTO_START => "Automatic",
            SERVICE_DISABLED => "Disabled",
            SERVICE_DEMAND_START if key.open_subkey("TriggerInfo").is_ok() => "On trigger",
            SERVICE_DEMAND_START => "Manual",
            _ => continue,
        };
        let display = key
            .get_value::<String, _>("DisplayName")
            .ok()
            .filter(|s| !s.starts_with('@'))
            .unwrap_or_else(|| name.clone());
        let command = key.get_value("ImagePath").unwrap_or_default();
        let mut item = StartupItem::new(
            Kind::Service,
            display,
            command,
            name,
            mode.into(),
            start != SERVICE_DISABLED,
        );
        if let Ok(status) = manager
            .service(&item.location, SERVICE_QUERY_STATUS)
            .and_then(|s| s.status())
        {
            item.running = status.dwCurrentState == SERVICE_RUNNING;
            item.can_stop = item.running
                && !item.windows
                && status.dwControlsAccepted & SERVICE_ACCEPT_STOP != 0;
        }
        items.push(item);
    }
    Ok(())
}

pub(super) fn set(item: &StartupItem, enabled: bool) -> Result<bool> {
    let service = Handle::manager()?.service(&item.location, SERVICE_CHANGE_CONFIG)?;
    let config = RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey(format!(r"{SERVICES}\{}", item.location))
        .map_err(|e| e.to_string())?;
    let (modes, _) = RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey(MODES)
        .map_err(|e| e.to_string())?;
    let current: u32 = config.get_value("Start").map_err(|e| e.to_string())?;
    let mode = if enabled && current == SERVICE_DISABLED {
        match modes.get_value::<u32, _>(&item.location) {
            Ok(SERVICE_DEMAND_START) => SERVICE_DEMAND_START,
            _ => SERVICE_AUTO_START,
        }
    } else if !enabled && matches!(current, SERVICE_AUTO_START | SERVICE_DEMAND_START) {
        modes
            .set_value(&item.location, &current)
            .map_err(|e| e.to_string())?;
        SERVICE_DISABLED
    } else {
        return Err("The service changed. Refresh and try again.".into());
    };
    // SAFETY: Only start mode changes. Preserve executable, account, delayed flag and dependencies.
    let ok = unsafe {
        ChangeServiceConfigW(
            service.0,
            SERVICE_NO_CHANGE,
            mode,
            SERVICE_NO_CHANGE,
            null(),
            null(),
            null_mut(),
            null(),
            null(),
            null(),
            null(),
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error().to_string());
    }
    let actual: u32 = config.get_value("Start").map_err(|e| e.to_string())?;
    if enabled && actual == mode {
        let _ = modes.delete_value(&item.location);
    }
    Ok(actual != SERVICE_DISABLED)
}

pub(super) fn stop(name: &str) -> Result<()> {
    let service = Handle::manager()?.service(name, SERVICE_STOP | SERVICE_QUERY_STATUS)?;
    let mut status = service.status()?;
    if status.dwCurrentState == SERVICE_STOPPED {
        return Ok(());
    }
    // SAFETY: The handle has stop permission and status is a writable result buffer.
    if unsafe { ControlService(service.0, SERVICE_CONTROL_STOP, &mut status) } == 0 {
        return Err(io::Error::last_os_error().to_string());
    }
    let start = Instant::now();
    while service.status()?.dwCurrentState != SERVICE_STOPPED {
        if start.elapsed() > Duration::from_secs(20) {
            return Err("The service is still running after 20 seconds.".into());
        }
        std::thread::sleep(Duration::from_millis(300));
    }
    Ok(())
}
