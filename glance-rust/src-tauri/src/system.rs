mod devices;
pub(crate) mod history;
pub(crate) mod network;
pub(crate) mod notifications;
mod performance;
pub(crate) mod ports;
mod process_network;
mod processes;
mod temperatures;
pub(crate) mod tray;

use std::num::NonZeroU32;
use std::sync::{Arc, Mutex};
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
    skip_volumes: bool,
    last_sample: Option<Instant>,
    cpu: Option<CpuTimes>,
    processes: Option<Processes>,
    network: Network,
    query: Option<Query>,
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
            self.query = Query::open(true);
        }
        if !self.skip_volumes
            && (reset
                || self
                    .volumes
                    .as_ref()
                    .is_none_or(|(last, _)| now.duration_since(*last) >= Duration::from_secs(10)))
        {
            self.volumes = Some((now, devices::volumes()));
        }
        let memory = memory_status();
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
            total_bytes: memory.as_ref().map(|m| m.ullTotalPhys),
            available_bytes: memory.map(|m| m.ullAvailPhys),
            uptime_seconds: uptime_ms / 1000,
            logical_processors: NonZeroU32::new(processors),
            adapters: self.network.sample(interval),
            volumes: self
                .volumes
                .as_ref()
                .and_then(|(_, volumes)| volumes.clone()),
            processes,
            performance,
            temperatures: read_temperatures(),
        }
    }
}

fn read_temperatures() -> Temperatures {
    static SENSOR: Mutex<Option<TemperatureSampler>> = Mutex::new(None);
    SENSOR
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get_or_insert_with(TemperatureSampler::default)
        .sample(Instant::now())
}

fn memory_status() -> Option<MEMORYSTATUSEX> {
    let mut memory = MEMORYSTATUSEX {
        dwLength: size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    // SAFETY: The buffer is writable and sized for GlobalMemoryStatusEx.
    (unsafe { GlobalMemoryStatusEx(&mut memory) } != 0).then_some(memory)
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct IslandStats {
    cpu: Option<f64>,
    logical_processors: Option<NonZeroU32>,
    uptime_seconds: Option<u64>,
    memory: Option<u32>,
    total_bytes: Option<u64>,
    available_bytes: Option<u64>,
    gpu: Option<f64>,
    dedicated_gpu_bytes: Option<f64>,
    adapters: Option<Vec<Adapter>>,
}

#[derive(Default)]
struct IslandCounters {
    cpu: Option<CpuTimes>,
    network: Network,
    query: Option<Query>,
    last: Option<Instant>,
}

// Detach immediately on window teardown, even during a blocking PDH collection.
static ISLAND: Mutex<Option<Arc<Mutex<IslandCounters>>>> = Mutex::new(None);

pub(crate) fn stop_island_stats() {
    ISLAND.lock().unwrap_or_else(|e| e.into_inner()).take();
}

#[tauri::command]
pub(crate) async fn island_stats(system: bool, network: bool) -> Result<IslandStats, String> {
    if !system && !network {
        stop_island_stats();
        return Ok(IslandStats::default());
    }
    let counters = ISLAND
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get_or_insert_default()
        .clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut counters = counters.lock().map_err(|_| "Island sampler unavailable")?;
        Ok(counters.sample(system, network))
    })
    .await
    .map_err(|_| "Island sampler stopped".to_owned())?
}

impl IslandCounters {
    fn sample(&mut self, system: bool, network: bool) -> IslandStats {
        let mut stats = IslandStats::default();
        let now = Instant::now();
        let elapsed = self
            .last
            .replace(now)
            .map(|t| now.duration_since(t).as_secs_f64())
            .filter(|s| (0.01..=10.).contains(s));
        if system {
            // SAFETY: These queries take no pointers and ALL_PROCESSOR_GROUPS is a valid selector.
            let uptime = unsafe { GetTickCount64() };
            stats.logical_processors =
                NonZeroU32::new(unsafe { GetActiveProcessorCount(ALL_PROCESSOR_GROUPS) });
            stats.uptime_seconds = Some(uptime / 1000);
            stats.cpu = cpu_percent(&mut self.cpu, uptime);
            if let Some(memory) = memory_status() {
                stats.memory = Some(memory.dwMemoryLoad);
                stats.total_bytes = Some(memory.ullTotalPhys);
                stats.available_bytes = Some(memory.ullAvailPhys);
            }
            let continuous = elapsed.is_some() && self.query.is_some();
            if self.query.is_none() {
                self.query = Query::open(false);
            }
            if let Some(query) = &mut self.query {
                let performance = query.sample(continuous, false);
                stats.gpu = performance.gpu_percent;
                stats.dedicated_gpu_bytes = performance.dedicated_gpu_bytes;
            }
        } else {
            self.query = None;
            self.cpu = None;
        }
        if network {
            stats.adapters = self.network.sample(elapsed);
        } else {
            self.network = Network::default();
        }
        stats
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
    fn island_discards_system_baselines_in_network_only_mode() {
        let mut counters = IslandCounters::default();
        let first = counters.sample(true, false);
        assert!(first.cpu.is_none() && first.gpu.is_none());
        assert!(first.total_bytes.is_some() && first.logical_processors.is_some());
        assert!(first.adapters.is_none());
        let network = counters.sample(false, true);
        assert!(network.memory.is_none() && network.dedicated_gpu_bytes.is_none());
        assert!(counters.query.is_none() && counters.cpu.is_none());
    }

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
