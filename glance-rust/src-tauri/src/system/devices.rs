use std::{collections::HashMap, ptr, slice};

use serde::Serialize;
use windows_sys::Win32::{
    NetworkManagement::{
        IpHelper::{FreeMibTable, GetIfTable2, IF_TYPE_SOFTWARE_LOOPBACK, MIB_IF_TABLE2},
        Ndis::IfOperStatusUp,
    },
    Storage::FileSystem::{GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives},
    System::WindowsProgramming::{DRIVE_FIXED, DRIVE_REMOVABLE},
};

// FilterInterface in MIB_IF_ROW2.InterfaceAndOperStatusFlags.
const FILTER_INTERFACE: u8 = 1 << 1;

#[derive(Default)]
pub(super) struct Network {
    previous: HashMap<u64, (u64, u64)>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Adapter {
    id: u32,
    name: String,
    received_bytes: u64,
    sent_bytes: u64,
    received_bytes_per_second: Option<f64>,
    sent_bytes_per_second: Option<f64>,
}

struct InterfaceTable(*mut MIB_IF_TABLE2);

impl Drop for InterfaceTable {
    fn drop(&mut self) {
        // SAFETY: This table was allocated by GetIfTable2.
        unsafe { FreeMibTable(self.0.cast()) };
    }
}

impl Network {
    pub(super) fn sample(&mut self, interval: Option<f64>) -> Option<Vec<Adapter>> {
        let mut table = ptr::null_mut();
        // SAFETY: Windows writes the address of the allocated interface table here.
        if unsafe { GetIfTable2(&mut table) } != 0 || table.is_null() {
            self.previous.clear();
            return None;
        }
        let table = InterfaceTable(table);
        // SAFETY: The returned allocation contains NumEntries rows in its flexible array.
        let rows: &[windows_sys::Win32::NetworkManagement::IpHelper::MIB_IF_ROW2] = unsafe {
            slice::from_raw_parts(
                ptr::addr_of!((*table.0).Table).cast(),
                (*table.0).NumEntries as usize,
            )
        };
        let previous = std::mem::take(&mut self.previous);
        let mut adapters = Vec::new();
        for row in rows {
            if row.OperStatus != IfOperStatusUp
                || row.Type == IF_TYPE_SOFTWARE_LOOPBACK
                || row.InterfaceAndOperStatusFlags._bitfield & FILTER_INTERFACE != 0
            {
                continue;
            }
            // SAFETY: Value is the integer representation of the interface LUID.
            let luid = unsafe { row.InterfaceLuid.Value };
            let rate = |now: u64, before: u64| {
                interval
                    .zip(now.checked_sub(before))
                    .map(|(seconds, delta)| delta as f64 / seconds)
            };
            let prior = previous.get(&luid);
            let name_len = row
                .Alias
                .iter()
                .position(|&unit| unit == 0)
                .unwrap_or(row.Alias.len());
            adapters.push(Adapter {
                id: row.InterfaceIndex,
                name: String::from_utf16_lossy(&row.Alias[..name_len]),
                received_bytes: row.InOctets,
                sent_bytes: row.OutOctets,
                received_bytes_per_second: prior
                    .and_then(|&(before, _)| rate(row.InOctets, before)),
                sent_bytes_per_second: prior.and_then(|&(_, before)| rate(row.OutOctets, before)),
            });
            self.previous.insert(luid, (row.InOctets, row.OutOctets));
        }
        adapters.sort_unstable_by(|a, b| a.name.cmp(&b.name));
        Some(adapters)
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Volume {
    pub(super) drive: String,
    pub(super) total_bytes: u64,
    pub(super) free_bytes: u64,
    pub(super) removable: bool,
}

pub(super) fn volumes() -> Option<Vec<Volume>> {
    // SAFETY: This call takes no arguments.
    let mask = unsafe { GetLogicalDrives() };
    if mask == 0 {
        return None;
    }
    let mut volumes = Vec::new();
    for letter in b'A'..=b'Z' {
        if mask & (1 << (letter - b'A')) == 0 {
            continue;
        }
        let root = [u16::from(letter), b':' as u16, b'\\' as u16, 0];
        let (mut capacity, mut free) = (0, 0);
        // SAFETY: Root is NUL-terminated.
        let kind = unsafe { GetDriveTypeW(root.as_ptr()) };
        // SAFETY: Root is NUL-terminated and the output pointers are writable.
        let available = matches!(kind, DRIVE_FIXED | DRIVE_REMOVABLE)
            && unsafe {
                GetDiskFreeSpaceExW(root.as_ptr(), ptr::null_mut(), &mut capacity, &mut free) != 0
            };
        if available && capacity > 0 {
            volumes.push(Volume {
                drive: format!("{}:", char::from(letter)),
                total_bytes: capacity,
                free_bytes: free.min(capacity),
                removable: kind == DRIVE_REMOVABLE,
            });
        }
    }
    Some(volumes)
}
