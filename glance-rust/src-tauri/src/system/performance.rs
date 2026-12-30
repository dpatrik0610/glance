use std::{collections::HashMap, ptr, slice};

use serde::Serialize;
use windows_sys::Win32::System::Performance::{
    PDH_CSTATUS_NEW_DATA, PDH_CSTATUS_VALID_DATA, PDH_FMT_COUNTERVALUE,
    PDH_FMT_COUNTERVALUE_ITEM_W, PDH_FMT_DOUBLE, PDH_HCOUNTER, PDH_HQUERY, PDH_MORE_DATA,
    PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData, PdhGetFormattedCounterArrayW,
    PdhGetFormattedCounterValue, PdhOpenQueryW,
};

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Performance {
    pub(super) gpu_percent: Option<f64>,
    pub(super) dedicated_gpu_bytes: Option<f64>,
    disk_read_bytes_per_second: Option<f64>,
    disk_write_bytes_per_second: Option<f64>,
}

pub(super) struct Query {
    handle: PDH_HQUERY,
    gpu: PDH_HCOUNTER,
    dedicated: PDH_HCOUNTER,
    disk_read: PDH_HCOUNTER,
    disk_write: PDH_HCOUNTER,
    buffer: Vec<u64>,
    pub(super) gpu_processes: HashMap<usize, f64>,
}

// SAFETY: PDH queries may be used from different threads. The sampler mutex serializes access.
unsafe impl Send for Query {}

impl Drop for Query {
    fn drop(&mut self) {
        // SAFETY: The query owns the handle and all its counters.
        unsafe { PdhCloseQuery(self.handle) };
    }
}

impl Query {
    pub(super) fn open(include_disk: bool) -> Option<Self> {
        let mut handle = ptr::null_mut();
        // SAFETY: A null data source selects real-time counters and handle is writable.
        if unsafe { PdhOpenQueryW(ptr::null(), 0, &mut handle) } != 0 {
            return None;
        }
        let add = |path: &str| {
            let path: Vec<u16> = path.encode_utf16().chain([0]).collect();
            let mut counter = ptr::null_mut();
            // SAFETY: The path is NUL-terminated and the query handle is valid.
            if unsafe { PdhAddEnglishCounterW(handle, path.as_ptr(), 0, &mut counter) } == 0 {
                counter
            } else {
                ptr::null_mut()
            }
        };
        let disk = |path| {
            if include_disk {
                add(path)
            } else {
                ptr::null_mut()
            }
        };
        Some(Self {
            handle,
            gpu: add(r"\GPU Engine(*)\Utilization Percentage"),
            dedicated: add(r"\GPU Adapter Memory(*)\Dedicated Usage"),
            disk_read: disk(r"\PhysicalDisk(_Total)\Disk Read Bytes/sec"),
            disk_write: disk(r"\PhysicalDisk(_Total)\Disk Write Bytes/sec"),
            buffer: Vec::new(),
            gpu_processes: HashMap::new(),
        })
    }

    pub(super) fn sample(&mut self, continuous: bool, include_processes: bool) -> Performance {
        self.gpu_processes.clear();
        // SAFETY: The query owns the handle.
        if unsafe { PdhCollectQueryData(self.handle) } != 0 {
            return Performance::default();
        }
        let gpu_percent = if continuous {
            let mut engines = HashMap::new();
            for (name, value) in array(self.gpu, &mut self.buffer) {
                if let Some((pid, engine)) = engine_instance(name) {
                    *engines.entry(engine).or_insert(0.0) += value;
                    if include_processes && value > 0.0 {
                        let busiest = self.gpu_processes.entry(pid).or_insert(0.0);
                        *busiest = busiest.max(value);
                    }
                }
            }
            engines
                .into_values()
                .reduce(f64::max)
                .map(|value| value.min(100.0))
        } else {
            None
        };
        let dedicated_gpu_bytes = array(self.dedicated, &mut self.buffer)
            .map(|(_, value)| value)
            .reduce(|a, b| a + b);
        Performance {
            gpu_percent,
            dedicated_gpu_bytes,
            disk_read_bytes_per_second: continuous.then(|| counter_value(self.disk_read)).flatten(),
            disk_write_bytes_per_second: continuous
                .then(|| counter_value(self.disk_write))
                .flatten(),
        }
    }
}

fn engine_instance(name: &[u16]) -> Option<(usize, &[u16])> {
    let prefix = (*b"pid_").map(u16::from);
    let tail = name.strip_prefix(prefix.as_slice())?;
    let separator = tail.iter().position(|&unit| unit == u16::from(b'_'))?;
    let digits = &tail[..separator];
    if digits.is_empty() || tail.len() == separator + 1 {
        return None;
    }
    let pid = digits.iter().try_fold(0_u32, |pid, &unit| {
        let digit = unit.checked_sub(u16::from(b'0'))?;
        if digit > 9 {
            return None;
        }
        pid.checked_mul(10)?.checked_add(u32::from(digit))
    })?;
    Some((pid as usize, &tail[separator + 1..]))
}

fn value(value: PDH_FMT_COUNTERVALUE) -> Option<f64> {
    if !matches!(value.CStatus, PDH_CSTATUS_VALID_DATA | PDH_CSTATUS_NEW_DATA) {
        return None;
    }
    // SAFETY: Both formatting calls request PDH_FMT_DOUBLE.
    let value = unsafe { value.Anonymous.doubleValue };
    (value.is_finite() && value >= 0.0).then_some(value)
}

fn counter_value(counter: PDH_HCOUNTER) -> Option<f64> {
    if counter.is_null() {
        return None;
    }
    let mut formatted = PDH_FMT_COUNTERVALUE::default();
    // SAFETY: The counter is valid and formatted points to writable storage.
    if unsafe {
        PdhGetFormattedCounterValue(counter, PDH_FMT_DOUBLE, ptr::null_mut(), &mut formatted)
    } == 0
    {
        value(formatted)
    } else {
        None
    }
}

fn array(counter: PDH_HCOUNTER, buffer: &mut Vec<u64>) -> impl Iterator<Item = (&[u16], f64)> {
    let count = fill_array(counter, buffer).unwrap_or_default();
    let base = buffer.as_ptr().cast::<u8>();
    // SAFETY: The item array fits inside the aligned, initialized buffer.
    let items = unsafe { slice::from_raw_parts(base.cast::<PDH_FMT_COUNTERVALUE_ITEM_W>(), count) };
    items.iter().filter_map(move |item| {
        let offset = (item.szName as usize).checked_sub(base as usize)?;
        let bytes = size_of_val(buffer.as_slice());
        if offset % 2 != 0 || offset >= bytes {
            return None;
        }
        // SAFETY: The UTF-16 range fits inside the aligned buffer.
        let name =
            unsafe { slice::from_raw_parts(base.add(offset).cast::<u16>(), (bytes - offset) / 2) };
        let name = &name[..name.iter().position(|&unit| unit == 0)?];
        Some((name, value(item.FmtValue)?))
    })
}

fn fill_array(counter: PDH_HCOUNTER, buffer: &mut Vec<u64>) -> Option<usize> {
    if counter.is_null() {
        return None;
    }
    for _ in 0..3 {
        let capacity = size_of_val(buffer.as_slice());
        let mut bytes = capacity as u32;
        let mut count = 0;
        let items = if capacity == 0 {
            ptr::null_mut()
        } else {
            buffer.as_mut_ptr().cast()
        };
        // SAFETY: Items is aligned and writable for capacity bytes, or null for a size query.
        let status = unsafe {
            PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, &mut bytes, &mut count, items)
        };
        let bytes = bytes as usize;
        if status == 0 {
            return ((count as usize) <= capacity / size_of::<PDH_FMT_COUNTERVALUE_ITEM_W>())
                .then_some(count as usize);
        }
        if status != PDH_MORE_DATA || bytes <= capacity || bytes > 16 * 1024 * 1024 {
            return None;
        }
        buffer.resize(bytes.div_ceil(size_of::<u64>()), 0);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn processes_on_the_same_gpu_engine_share_an_instance_key() {
        let one: Vec<_> = "pid_123_luid_0x0_0x1_phys_0_eng_0_engtype_3D"
            .encode_utf16()
            .collect();
        let two: Vec<_> = "pid_456_luid_0x0_0x1_phys_0_eng_0_engtype_3D"
            .encode_utf16()
            .collect();
        let three: Vec<_> = "pid_123_luid_0x0_0x2_phys_0_eng_0_engtype_3D"
            .encode_utf16()
            .collect();
        let (pid_one, engine_one) = engine_instance(&one).unwrap();
        let (pid_two, engine_two) = engine_instance(&two).unwrap();
        assert_eq!((pid_one, pid_two), (123, 456));
        assert_eq!(engine_one, engine_two);
        assert_ne!(engine_one, engine_instance(&three).unwrap().1);
        let invalid: Vec<_> = "pid_bad_luid_0".encode_utf16().collect();
        assert!(engine_instance(&invalid).is_none());
    }
}
