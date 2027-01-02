use std::{
    collections::HashMap,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    slice,
};

use ntapi::ntexapi::{
    NtQuerySystemInformation, SYSTEM_PROCESS_INFORMATION, SystemProcessInformation,
};
use serde::Serialize;
use windows_sys::Win32::{
    Foundation::{FILETIME, STATUS_INFO_LENGTH_MISMATCH},
    System::Threading::{
        GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
    },
};

const MAX_BUFFER_BYTES: usize = 64 * 1024 * 1024;

#[derive(Default)]
pub(super) struct Processes {
    buffer: Vec<u64>,
    previous: HashMap<usize, Counters>,
    current: HashMap<usize, Counters>,
}

#[derive(Clone, Copy)]
struct Counters {
    created: i64,
    cpu: u64,
    read: u64,
    write: u64,
}

impl Counters {
    fn since(self, before: Self) -> Option<(u64, u64, u64)> {
        if self.created != before.created {
            return None;
        }
        Some((
            self.cpu.checked_sub(before.cpu)?,
            self.read.checked_sub(before.read)?,
            self.write.checked_sub(before.write)?,
        ))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ProcessGroup {
    name: String,
    count: u32,
    working_set_bytes: u64,
    private_bytes: u64,
    cpu_percent: Option<f64>,
    gpu_percent: Option<f64>,
    io_bytes_per_second: Option<f64>,
    read_bytes_per_second: Option<f64>,
    write_bytes_per_second: Option<f64>,
    network_endpoints: Option<u32>,
}

pub(super) fn retain_history_leaders(groups: &mut Vec<ProcessGroup>) {
    if groups.len() <= 5 {
        return;
    }
    let mut keep = vec![false; groups.len()];
    let mut indices: Vec<_> = (0..groups.len()).collect();
    let metrics: [fn(&ProcessGroup) -> Option<f64>; 4] = [
        |g| g.cpu_percent,
        |g| g.gpu_percent,
        |g| Some(g.working_set_bytes as f64),
        |g| g.io_bytes_per_second,
    ];
    for metric in metrics {
        indices.select_nth_unstable_by(5, |&a, &b| {
            let value = |i: usize| metric(&groups[i]).unwrap_or_default();
            value(b).total_cmp(&value(a)).then(a.cmp(&b))
        });
        for &i in indices.iter().take(5) {
            if metric(&groups[i]).is_some_and(|v| v > 0.0) {
                keep[i] = true;
            }
        }
    }
    let mut selected = keep.into_iter();
    groups.retain(|_| selected.next().unwrap_or_default());
}

impl Processes {
    pub(super) fn sample(
        &mut self,
        interval: Option<f64>,
        logical_processors: u32,
        gpu_processes: Option<&HashMap<usize, f64>>,
        network_endpoints: Option<&HashMap<usize, u32>>,
    ) -> Option<Vec<ProcessGroup>> {
        let mut groups = HashMap::<String, ProcessGroup>::new();
        self.current.clear();
        let result = visit_processes(&mut self.buffer, |row, pid, name| {
            let group = groups
                .entry(name.to_lowercase())
                .or_insert_with(|| ProcessGroup {
                    name: name.into(),
                    count: 0,
                    working_set_bytes: 0,
                    private_bytes: 0,
                    cpu_percent: None,
                    gpu_percent: None,
                    io_bytes_per_second: None,
                    read_bytes_per_second: None,
                    write_bytes_per_second: None,
                    network_endpoints: None,
                });
            group.count += 1;
            group.working_set_bytes += row.WorkingSetSize as u64;
            group.private_bytes += row.PrivatePageCount as u64;
            if let Some(endpoints) = network_endpoints {
                *group.network_endpoints.get_or_insert(0) +=
                    endpoints.get(&pid).copied().unwrap_or_default();
            }
            // SAFETY: These Windows LARGE_INTEGER fields contain signed 64-bit counters.
            let counters = unsafe {
                Counters {
                    created: *row.CreateTime.QuadPart(),
                    cpu: (*row.UserTime.QuadPart() as u64)
                        .saturating_add(*row.KernelTime.QuadPart() as u64),
                    read: *row.ReadTransferCount.QuadPart() as u64,
                    write: *row.WriteTransferCount.QuadPart() as u64,
                }
            };
            if let Some((seconds, (cpu, read, write))) = interval.zip(
                self.previous
                    .get(&pid)
                    .and_then(|before| counters.since(*before)),
            ) {
                if logical_processors > 0 {
                    *group.cpu_percent.get_or_insert(0.0) +=
                        cpu as f64 / (seconds * 100_000.0 * f64::from(logical_processors));
                }
                let read = read as f64 / seconds;
                let write = write as f64 / seconds;
                *group.io_bytes_per_second.get_or_insert(0.0) += read + write;
                *group.read_bytes_per_second.get_or_insert(0.0) += read;
                *group.write_bytes_per_second.get_or_insert(0.0) += write;
                if let Some(gpu) = gpu_processes {
                    *group.gpu_percent.get_or_insert(0.0) +=
                        gpu.get(&pid).copied().unwrap_or_default();
                }
            }
            self.current.insert(pid, counters);
        });
        if result.is_none() {
            self.previous.clear();
            return None;
        }
        std::mem::swap(&mut self.previous, &mut self.current);
        let mut groups: Vec<_> = groups.into_values().collect();
        for group in &mut groups {
            group.cpu_percent = group.cpu_percent.map(|percent| percent.min(100.0));
            group.gpu_percent = group.gpu_percent.map(|percent| percent.min(100.0));
        }
        Some(groups)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProcessDetail {
    pid: u32,
    parent_pid: u32,
    threads: u32,
    handles: u32,
    working_set_bytes: u64,
    private_bytes: u64,
    started_at_ms: Option<u64>,
    executable: Option<String>,
}

pub(super) fn details_for(name: &str) -> Option<Vec<ProcessDetail>> {
    let mut details = Vec::new();
    let target = name.to_lowercase();
    let mut path_buffer = Vec::new();
    visit_processes(&mut Vec::new(), |row, pid, name| {
        if name.to_lowercase() != target {
            return;
        }
        let Ok(pid) = u32::try_from(pid) else { return };
        // SAFETY: CreateTime contains a signed count of 100 ns ticks since 1601.
        let created = unsafe { *row.CreateTime.QuadPart() } as u64;
        details.push(ProcessDetail {
            pid,
            parent_pid: row.InheritedFromUniqueProcessId as u32,
            threads: row.NumberOfThreads,
            handles: row.HandleCount,
            working_set_bytes: row.WorkingSetSize as u64,
            private_bytes: row.PrivatePageCount as u64,
            started_at_ms: created
                .checked_sub(116_444_736_000_000_000)
                .map(|ticks| ticks / 10_000),
            executable: executable_path(pid, created, &mut path_buffer),
        });
    })?;
    details.sort_unstable_by_key(|row| row.pid);
    Some(details)
}

fn executable_path(pid: u32, created: u64, buffer: &mut Vec<u16>) -> Option<String> {
    // SAFETY: A successful call yields a process handle owned by this function.
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() {
        return None;
    }
    // SAFETY: The non-null handle is owned, and the time outputs are distinct and writable.
    let handle = unsafe { OwnedHandle::from_raw_handle(handle) };
    let [mut start, mut exit, mut kernel, mut user] = [FILETIME::default(); 4];
    if unsafe {
        GetProcessTimes(
            handle.as_raw_handle(),
            &mut start,
            &mut exit,
            &mut kernel,
            &mut user,
        )
    } == 0
        || (u64::from(start.dwHighDateTime) << 32 | u64::from(start.dwLowDateTime)) != created
    {
        return None;
    }
    buffer.resize(32_768, 0);
    let mut size = buffer.len() as u32;
    // SAFETY: The handle remains open and the buffer is writable for size UTF-16 units.
    let ok = unsafe {
        QueryFullProcessImageNameW(handle.as_raw_handle(), 0, buffer.as_mut_ptr(), &mut size)
    };
    (ok != 0).then(|| String::from_utf16_lossy(&buffer[..size as usize]))
}

pub(super) fn visit_processes(
    buffer: &mut Vec<u64>,
    mut visit: impl FnMut(&SYSTEM_PROCESS_INFORMATION, usize, &str),
) -> Option<()> {
    let length = read_process_list(buffer)?;
    let base = buffer.as_ptr().cast::<u8>();
    let mut offset = 0;
    loop {
        let record_size = size_of::<SYSTEM_PROCESS_INFORMATION>();
        if length - offset < record_size {
            return None;
        }
        // SAFETY: A successful query filled the buffer and the fixed-size record fits.
        let row = unsafe {
            base.add(offset)
                .cast::<SYSTEM_PROCESS_INFORMATION>()
                .read_unaligned()
        };
        let pid = row.UniqueProcessId as usize;
        if pid != 0 {
            let name = process_name(&row, buffer, length).unwrap_or_else(|| {
                if pid == 4 {
                    "System".into()
                } else {
                    format!("PID {pid}")
                }
            });
            let name = match name.get(name.len().saturating_sub(4)..) {
                Some(suffix) if suffix.eq_ignore_ascii_case(".exe") => &name[..name.len() - 4],
                _ => &name,
            };
            visit(&row, pid, name);
        }
        let next = row.NextEntryOffset as usize;
        if next == 0 {
            return Some(());
        }
        if next < record_size || next > length - offset {
            return None;
        }
        offset += next;
    }
}

fn read_process_list(buffer: &mut Vec<u64>) -> Option<usize> {
    if buffer.is_empty() {
        buffer.resize(128 * 1024 / size_of::<u64>(), 0);
    }
    loop {
        let capacity = buffer.len() * size_of::<u64>();
        let mut length = 0;
        // SAFETY: The buffer is aligned and writable for capacity bytes.
        let status = unsafe {
            NtQuerySystemInformation(
                SystemProcessInformation,
                buffer.as_mut_ptr().cast(),
                capacity as u32,
                &mut length,
            )
        };
        let length = length as usize;
        if status != STATUS_INFO_LENGTH_MISMATCH {
            return (status == 0 && length <= capacity).then_some(length);
        }
        let needed = capacity.saturating_mul(2).max(length);
        if needed > MAX_BUFFER_BYTES {
            return None;
        }
        buffer.resize(needed.div_ceil(size_of::<u64>()), 0);
    }
}

fn process_name(row: &SYSTEM_PROCESS_INFORMATION, buffer: &[u64], length: usize) -> Option<String> {
    let bytes = row.ImageName.Length as usize;
    let offset = (row.ImageName.Buffer as usize).checked_sub(buffer.as_ptr() as usize)?;
    if bytes == 0 || bytes % 2 != 0 || offset % 2 != 0 || offset.checked_add(bytes)? > length {
        return None;
    }
    // SAFETY: The aligned UTF-16 range fits inside the initialized query buffer.
    let text = unsafe {
        slice::from_raw_parts(
            buffer.as_ptr().cast::<u8>().add(offset).cast::<u16>(),
            bytes / 2,
        )
    };
    Some(String::from_utf16_lossy(text))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn details_include_the_requested_running_process() {
        let executable = std::env::current_exe().unwrap();
        let name = executable.file_stem().unwrap().to_str().unwrap();
        let detail = details_for(name)
            .unwrap()
            .into_iter()
            .find(|row| row.pid == std::process::id())
            .unwrap();
        assert!(detail.threads > 0);
        assert!(
            detail.executable.is_some_and(
                |path| std::path::Path::new(&path).file_name() == executable.file_name()
            )
        );
    }

    #[test]
    fn details_return_empty_for_a_process_group_that_is_no_longer_running() {
        assert!(
            details_for("GlanceMissingProcessFixture")
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn reused_pid_does_not_inherit_usage() {
        let before = Counters {
            created: 1,
            cpu: 100,
            read: 100,
            write: 50,
        };
        let after = Counters {
            created: 2,
            cpu: 200,
            read: 200,
            write: 100,
        };
        assert!(after.since(before).is_none());
    }

    #[test]
    fn read_and_write_deltas_are_independent() {
        let before = Counters {
            created: 1,
            cpu: 100,
            read: 500,
            write: 100,
        };
        let after = Counters {
            cpu: 110,
            read: 520,
            write: 140,
            ..before
        };
        assert_eq!(after.since(before), Some((10, 20, 40)));
    }
}
