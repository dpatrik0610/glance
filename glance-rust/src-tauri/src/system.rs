mod devices;
pub(crate) mod network;
mod performance;
mod process_network;
mod processes;
mod temperatures;

use std::num::NonZeroU32;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use devices::{Adapter, Network, Volume};
use performance::{Performance, Query};
use processes::{ProcessDetail, ProcessGroup, Processes};
use temperatures::{TemperatureSampler, Temperatures};

use serde::Serialize;
use windows_sys::Win32::Foundation::FILETIME;
use windows_sys::Win32::System::SystemInformation::{
    GetTickCount64, GlobalMemoryStatusEx, MEMORYSTATUSEX,
};
use windows_sys::Win32::System::Threading::{
    ALL_PROCESSOR_GROUPS, GetActiveProcessorCount, GetActiveProcessorGroupCount, GetSystemTimes,
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    cpu_percent: Option<f64>,
    total_bytes: Option<u64>,
    available_bytes: Option<u64>,
    uptime_seconds: u64,
    logical_processors: Option<NonZeroU32>,
    adapters: Option<Vec<Adapter>>,
    volumes: Option<Vec<Volume>>,
    processes: Option<Vec<ProcessGroup>>,
    performance: Performance,
    temperatures: Temperatures,
}

#[tauri::command]
pub(crate) async fn system_snapshot(
    reset: bool,
    include_endpoints: Option<bool>,
    include_processes: Option<bool>,
) -> Result<Snapshot, String> {
    static SAMPLER: Mutex<Option<Sampler>> = Mutex::new(None);
    tauri::async_runtime::spawn_blocking(move || {
        let mut sampler = SAMPLER.lock().map_err(|_| "System sampler unavailable")?;
        Ok(sampler.get_or_insert_with(Sampler::default).sample(
            reset,
            include_endpoints.unwrap_or_default(),
            include_processes.unwrap_or(true),
        ))
    })
    .await
    .map_err(|_| "System sampler stopped".to_owned())?
}

#[tauri::command]
pub(crate) async fn process_details(name: String) -> Result<Vec<ProcessDetail>, String> {
    if name.is_empty() || name.len() > 1024 {
        return Err("Invalid process name".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        processes::details_for(&name).ok_or_else(|| "Process details unavailable".to_owned())
    })
    .await
    .map_err(|_| "Process details unavailable".to_owned())?
}

#[derive(Default)]
struct Sampler {
    last_sample: Option<Instant>,
    cpu: Option<CpuTimes>,
    processes: Option<Processes>,
    network: Network,
    query: Option<Query>,
    temperatures: TemperatureSampler,
    volumes: Option<(Instant, Option<Vec<Volume>>)>,
}

impl Sampler {
    fn sample(
        &mut self,
        reset: bool,
        include_endpoints: bool,
        include_processes: bool,
    ) -> Snapshot {
        let now = Instant::now();
        let previous = self.last_sample.replace(now);
        let interval = previous
            .map(|before| now.duration_since(before))
            .filter(|interval| {
                !reset && interval.as_millis() >= 10 && *interval <= Duration::from_secs(10)
            })
            .map(|interval| interval.as_secs_f64());
        if interval.is_none() {
            self.cpu = None;
        }
        if self.query.is_none() && (previous.is_none() || reset) {
            self.query = Query::open();
        }
        if reset
            || self
                .volumes
                .as_ref()
                .is_none_or(|(last, _)| now.duration_since(*last) >= Duration::from_secs(10))
        {
            self.volumes = Some((now, devices::volumes()));
        }
        let mut memory = MEMORYSTATUSEX {
            dwLength: size_of::<MEMORYSTATUSEX>() as u32,
            ..Default::default()
        };
        // SAFETY: The buffer is writable, correctly sized and valid throughout the call.
        let has_memory = unsafe { GlobalMemoryStatusEx(&mut memory) } != 0;
        // SAFETY: These queries take no pointers and ALL_PROCESSOR_GROUPS is a valid selector.
        let (uptime_ms, processors) = unsafe {
            (
                GetTickCount64(),
                GetActiveProcessorCount(ALL_PROCESSOR_GROUPS),
            )
        };
        let performance = self
            .query
            .as_mut()
            .map_or_else(Performance::default, |query| {
                query.sample(interval.is_some(), include_processes)
            });
        let processes = if include_processes {
            let endpoints = include_endpoints.then(process_network::endpoints).flatten();
            self.processes.get_or_insert_default().sample(
                interval,
                processors,
                self.query
                    .as_ref()
                    .filter(|_| performance.gpu_percent.is_some())
                    .map(|query| &query.gpu_processes),
                endpoints.as_ref(),
            )
        } else {
            self.processes = None;
            None
        };
        Snapshot {
            cpu_percent: cpu_percent(&mut self.cpu, uptime_ms),
            total_bytes: has_memory.then_some(memory.ullTotalPhys),
            available_bytes: has_memory.then_some(memory.ullAvailPhys),
            uptime_seconds: uptime_ms / 1000,
            logical_processors: NonZeroU32::new(processors),
            adapters: self.network.sample(interval),
            volumes: self
                .volumes
                .as_ref()
                .and_then(|(_, volumes)| volumes.clone()),
            processes,
            performance,
            temperatures: self.temperatures.sample(now),
        }
    }
}

struct CpuTimes {
    uptime_ms: u64,
    total: u64,
    idle: u64,
}

impl CpuTimes {
    fn usage_since(&self, previous: &Self) -> Option<f64> {
        // Discard intervals spanning suspended polling in the tray.
        if self.uptime_ms.checked_sub(previous.uptime_ms)? > 10_000 {
            return None;
        }
        let total = self.total.checked_sub(previous.total)?;
        let idle = self.idle.checked_sub(previous.idle)?;
        let busy = total.checked_sub(idle)?;
        if total == 0 {
            return None;
        }
        Some(100.0 * busy as f64 / total as f64)
    }
}

fn cpu_percent(previous: &mut Option<CpuTimes>, uptime_ms: u64) -> Option<f64> {
    let [mut idle, mut kernel, mut user] = [FILETIME::default(); 3];
    // SAFETY: All three output buffers are distinct and writable. GetSystemTimes
    // only covers the calling processor group on multi-group systems.
    unsafe {
        if GetActiveProcessorGroupCount() != 1
            || GetSystemTimes(&mut idle, &mut kernel, &mut user) == 0
        {
            *previous = None;
            return None;
        }
    }

    let ticks =
        |time: FILETIME| (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime);
    let current = CpuTimes {
        uptime_ms,
        total: ticks(kernel) + ticks(user),
        idle: ticks(idle),
    };
    let usage = previous.as_ref().and_then(|last| current.usage_since(last));
    *previous = Some(current);
    usage
}

#[cfg(test)]
mod tests {
    use super::*;

    const BASELINE: CpuTimes = CpuTimes {
        uptime_ms: 1000,
        total: 400,
        idle: 100,
    };

    #[test]
    fn windows_reports_physical_memory() {
        let snapshot = Sampler::default().sample(true, false, true);
        let total = snapshot.total_bytes.expect("missing physical memory");
        let available = snapshot.available_bytes.expect("missing available memory");
        assert!(total > 0 && available <= total);
        assert!(snapshot.processes.is_some_and(|groups| !groups.is_empty()));
    }

    #[test]
    fn aggregate_sampling_drops_process_baselines_even_when_endpoints_requested() {
        let mut sampler = Sampler::default();
        sampler.sample(true, false, true);
        let snapshot = sampler.sample(false, true, false);
        assert!(snapshot.total_bytes.is_some());
        assert!(snapshot.processes.is_none());
        assert!(sampler.processes.is_none());
    }

    #[test]
    fn usage_excludes_idle_ticks() {
        let next = CpuTimes {
            uptime_ms: 2000,
            total: 600,
            idle: 250,
        };
        assert_eq!(next.usage_since(&BASELINE), Some(25.0));
    }

    #[test]
    fn unchanged_counters_are_unavailable() {
        assert_eq!(BASELINE.usage_since(&BASELINE), None);
    }

    #[test]
    fn resuming_after_a_long_pause_requires_a_new_baseline() {
        let next = CpuTimes {
            uptime_ms: 20_000,
            total: 600,
            idle: 250,
        };
        assert_eq!(next.usage_since(&BASELINE), None);
    }
}
