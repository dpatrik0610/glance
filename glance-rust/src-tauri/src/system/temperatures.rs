use std::{
    sync::mpsc::{self, Receiver, TryRecvError},
    time::{Duration, Instant},
};

use serde::Serialize;
use windows::{
    Win32::System::{
        Com::{
            CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
            CoSetProxyBlanket, CoUninitialize, EOAC_NONE, RPC_C_AUTHN_LEVEL_CALL,
            RPC_C_IMP_LEVEL_IMPERSONATE,
        },
        Rpc::{RPC_C_AUTHN_WINNT, RPC_C_AUTHZ_NONE},
        Variant::{VARIANT, VT_R4, VT_R8},
        Wmi::{
            IWbemContext, IWbemLocator, WBEM_FLAG_CONNECT_USE_MAX_WAIT, WBEM_FLAG_FORWARD_ONLY,
            WBEM_FLAG_RETURN_IMMEDIATELY, WBEM_GENERIC_FLAG_TYPE, WbemLocator,
        },
    },
    core::{BSTR, PCWSTR, w},
};
use windows_sys::Wdk::Graphics::Direct3D::{
    D3DKMT_ADAPTER_PERFDATA, D3DKMT_ADAPTERINFO, D3DKMT_CLOSEADAPTER, D3DKMT_ENUMADAPTERS2,
    D3DKMT_PHYSICAL_ADAPTER_COUNT, D3DKMT_QUERYADAPTERINFO, D3DKMTCloseAdapter,
    D3DKMTEnumAdapters2, D3DKMTQueryAdapterInfo, KMTQAITYPE_ADAPTERPERFDATA,
    KMTQAITYPE_PHYSICALADAPTERCOUNT, KMTQUERYADAPTERINFOTYPE,
};

#[derive(Clone, Copy, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Temperatures {
    pub(super) cpu_celsius: Option<f64>,
    pub(super) gpu_celsius: Option<f64>,
    pub(super) memory_celsius: Option<f64>,
    pub(super) storage_celsius: Option<f64>,
}

#[derive(Default)]
pub(super) struct TemperatureSampler {
    readings: Temperatures,
    provider_task: Option<Receiver<(Instant, ProviderReadings)>>,
    provider_read_at: Option<Instant>,
    provider_gpu: Option<f64>,
    next_provider: Option<Instant>,
    next_gpu: Option<Instant>,
}

#[derive(Default)]
struct ProviderReadings {
    cpu: Option<f64>,
    gpu: Option<f64>,
    memory: Option<f64>,
    storage: Option<f64>,
}

impl TemperatureSampler {
    pub(super) fn sample(&mut self, now: Instant) -> Temperatures {
        if self.next_gpu.is_none_or(|next| now >= next) {
            self.readings.gpu_celsius = gpu_temperature();
            let seconds = if self.readings.gpu_celsius.is_some() {
                2
            } else {
                15
            };
            self.next_gpu = Some(now + Duration::from_secs(seconds));
        }

        let fresh = |at| now.saturating_duration_since(at) <= Duration::from_secs(10);
        if self.provider_read_at.is_some_and(|at| !fresh(at)) {
            self.readings.cpu_celsius = None;
            self.provider_gpu = None;
            self.readings.memory_celsius = None;
            self.readings.storage_celsius = None;
            self.provider_read_at = None;
        }
        if let Some(task) = &self.provider_task {
            let readings = match task.try_recv() {
                Ok(readings) => Some(readings),
                Err(TryRecvError::Disconnected) => Some((now, ProviderReadings::default())),
                Err(TryRecvError::Empty) => None,
            };
            if let Some((at, readings)) = readings {
                self.provider_task = None;
                if fresh(at) {
                    self.provider_read_at = Some(at);
                    self.readings.cpu_celsius = readings.cpu;
                    self.provider_gpu = readings.gpu;
                    self.readings.memory_celsius = readings.memory;
                    self.readings.storage_celsius = readings.storage;
                    let any_reading = readings
                        .cpu
                        .or(readings.memory)
                        .or(readings.storage)
                        .is_some()
                        || (self.readings.gpu_celsius.is_none() && readings.gpu.is_some());
                    self.next_provider =
                        Some(now + Duration::from_secs(if any_reading { 5 } else { 30 }));
                }
            }
        }
        if self.provider_task.is_none() && self.next_provider.is_none_or(|next| now >= next) {
            let (send, receive) = mpsc::channel();
            self.provider_task = Some(receive);
            tauri::async_runtime::spawn_blocking(move || {
                let readings = provider_temperatures().unwrap_or_default();
                let _ = send.send((Instant::now(), readings));
            });
        }
        Temperatures {
            gpu_celsius: self.readings.gpu_celsius.or(self.provider_gpu),
            ..self.readings
        }
    }
}

fn gpu_temperature() -> Option<f64> {
    let mut list = D3DKMT_ENUMADAPTERS2::default();
    // SAFETY: A null pAdapters requests the adapter count.
    unsafe { D3DKMTEnumAdapters2(&mut list) };
    if !(1..=64).contains(&list.NumAdapters) {
        return None;
    }
    let mut adapters = vec![D3DKMT_ADAPTERINFO::default(); list.NumAdapters as usize];
    list.pAdapters = adapters.as_mut_ptr();
    // SAFETY: The array is writable for NumAdapters entries.
    if unsafe { D3DKMTEnumAdapters2(&mut list) } < 0 {
        return None;
    }

    adapters
        .into_iter()
        .filter(|adapter| adapter.hAdapter != 0)
        .filter_map(|adapter| {
            let handle = adapter.hAdapter;
            let mut physical = D3DKMT_PHYSICAL_ADAPTER_COUNT::default();
            // SAFETY: The count query expects a writable physical-adapter count structure.
            let count =
                if unsafe { query_adapter(handle, KMTQAITYPE_PHYSICALADAPTERCOUNT, &mut physical) }
                {
                    physical.Count.clamp(1, 64)
                } else {
                    1
                };
            let temperature = (0..count)
                .filter_map(|index| {
                    let mut data = D3DKMT_ADAPTER_PERFDATA {
                        PhysicalAdapterIndex: index,
                        ..Default::default()
                    };
                    // SAFETY: The telemetry query expects a writable perf data structure.
                    unsafe { query_adapter(handle, KMTQAITYPE_ADAPTERPERFDATA, &mut data) }
                        .then(|| adapter_temperature(data.Temperature))
                        .flatten()
                })
                .reduce(f64::max);
            // SAFETY: This process owns the handle returned by enumeration.
            unsafe { D3DKMTCloseAdapter(&D3DKMT_CLOSEADAPTER { hAdapter: handle }) };
            temperature
        })
        .reduce(f64::max)
}

unsafe fn query_adapter<T>(handle: u32, kind: KMTQUERYADAPTERINFOTYPE, data: &mut T) -> bool {
    let mut query = D3DKMT_QUERYADAPTERINFO {
        hAdapter: handle,
        Type: kind,
        pPrivateDriverData: std::ptr::from_mut(data).cast(),
        PrivateDriverDataSize: size_of::<T>() as u32,
    };
    // SAFETY: Callers supply the matching initialized Windows structure for kind.
    unsafe { D3DKMTQueryAdapterInfo(&mut query) >= 0 }
}

fn adapter_temperature(deci_celsius: u32) -> Option<f64> {
    (1..=1500)
        .contains(&deci_celsius)
        .then(|| f64::from(deci_celsius) / 10.0)
}

struct Apartment;

impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: This guard lives on the thread that successfully initialized COM.
        unsafe { CoUninitialize() };
    }
}

fn provider_temperatures() -> Option<ProviderReadings> {
    // SAFETY: COM is initialized and balanced on this worker thread. Interfaces are
    // released before the apartment. The query addresses only a local read-only provider.
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED).ok().ok()?;
        let _apartment = Apartment;
        let locator: IWbemLocator =
            CoCreateInstance(&WbemLocator, None, CLSCTX_INPROC_SERVER).ok()?;
        let empty = BSTR::new();
        let services = locator
            .ConnectServer(
                &BSTR::from("root\\LibreHardwareMonitor"),
                &empty,
                &empty,
                &empty,
                WBEM_FLAG_CONNECT_USE_MAX_WAIT.0,
                &empty,
                None::<&IWbemContext>,
            )
            .ok()?;
        CoSetProxyBlanket(
            &services,
            RPC_C_AUTHN_WINNT,
            RPC_C_AUTHZ_NONE,
            PCWSTR::null(),
            RPC_C_AUTHN_LEVEL_CALL,
            RPC_C_IMP_LEVEL_IMPERSONATE,
            None,
            EOAC_NONE,
        )
        .ok()?;
        let results = services
            .ExecQuery(
                &BSTR::from("WQL"),
                &BSTR::from(
                    "SELECT Identifier, Name, Value FROM Sensor WHERE SensorType = 'Temperature'",
                ),
                WBEM_GENERIC_FLAG_TYPE(WBEM_FLAG_FORWARD_ONLY.0 | WBEM_FLAG_RETURN_IMMEDIATELY.0),
                None::<&IWbemContext>,
            )
            .ok()?;
        let deadline = Instant::now() + Duration::from_secs(2);
        let mut readings = ProviderReadings::default();
        while Instant::now() < deadline {
            let mut row = [None];
            let mut count = 0;
            if results.Next(200, &mut row, &mut count).is_err() || count == 0 {
                break;
            }
            let [Some(sensor)] = row else { break };
            let [mut identifier, mut name, mut value] = std::array::from_fn(|_| VARIANT::default());
            if sensor
                .Get(w!("Identifier"), 0, &mut identifier, None, None)
                .is_ok()
                && sensor.Get(w!("Name"), 0, &mut name, None, None).is_ok()
                && sensor.Get(w!("Value"), 0, &mut value, None, None).is_ok()
                && matches!(value.vt(), VT_R4 | VT_R8)
                && let (Ok(identifier), Ok(name)) =
                    (BSTR::try_from(&identifier), BSTR::try_from(&name))
                && let Ok(value) = f64::try_from(&value)
                && (-50.0..=150.0).contains(&value)
            {
                readings.add(&identifier.to_string(), &name.to_string(), value);
            }
        }
        Some(readings)
    }
}

impl ProviderReadings {
    fn add(&mut self, identifier: &str, name: &str, value: f64) {
        let Some((device, sensor)) = identifier
            .strip_prefix('/')
            .and_then(|id| id.split_once('/'))
        else {
            return;
        };
        let temperature = match device {
            "intelcpu" | "amdcpu" if !name.contains("Distance to TjMax") => &mut self.cpu,
            "gpu-nvidia" | "gpu-amd" if name == "GPU Core" && value > 0.0 => &mut self.gpu,
            "memory" if sensor.starts_with("dimm/") => &mut self.memory,
            "hdd" | "ata" | "scsi" | "nvme" | "usb" | "sd" | "mmc" | "raid" | "sas" | "ahci"
            | "disk"
                if sensor
                    .rsplit('/')
                    .next()
                    .is_some_and(|index| index.parse::<u32>().is_ok_and(|index| index < 10)) =>
            {
                &mut self.storage
            }
            _ => return,
        };
        *temperature = Some(temperature.map_or(value, |before| before.max(value)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adapter_telemetry_converts_deci_celsius_and_omits_sentinels() {
        assert_eq!(adapter_temperature(457), Some(45.7));
        assert_eq!(adapter_temperature(0), None);
        assert_eq!(adapter_temperature(u32::MAX), None);
    }

    #[test]
    fn provider_temperatures_use_dedicated_devices_and_skip_thresholds() {
        let mut readings = ProviderReadings::default();
        readings.add("/intelcpu/0/temperature/1", "CPU Package", 51.0);
        readings.add("/intelcpu/0/temperature/2", "Core Distance to TjMax", 60.0);
        readings.add("/gpu-amd/0/temperature/0", "GPU Core", 54.0);
        readings.add("/gpu-amd/0/temperature/7", "GPU Hot Spot", 70.0);
        readings.add("/memory/dimm/1/temperature/0", "DIMM", 33.0);
        readings.add("/memory/dimm/2/temperature/0", "DIMM", 36.0);
        readings.add("/nvme/2/temperature/0", "Temperature", 49.0);
        readings.add("/nvme/2/temperature/10", "Warning Temperature", 82.0);
        readings.add("/lpc/chip/temperature/0", "CPU", 80.0);
        assert_eq!(
            (
                readings.cpu,
                readings.gpu,
                readings.memory,
                readings.storage
            ),
            (Some(51.0), Some(54.0), Some(36.0), Some(49.0))
        );
    }
}
