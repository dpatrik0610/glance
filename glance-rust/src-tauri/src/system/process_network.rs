use std::{collections::HashMap, ffi::c_void, mem::offset_of};

use windows_sys::Win32::{
    Foundation::ERROR_INSUFFICIENT_BUFFER,
    NetworkManagement::IpHelper::{
        GetExtendedTcpTable, GetExtendedUdpTable, MIB_TCP_STATE_ESTAB, MIB_TCP6ROW_OWNER_PID,
        MIB_TCP6TABLE_OWNER_PID, MIB_TCPROW_OWNER_PID, MIB_TCPTABLE_OWNER_PID,
        MIB_UDP6ROW_OWNER_PID, MIB_UDP6TABLE_OWNER_PID, MIB_UDPROW_OWNER_PID,
        MIB_UDPTABLE_OWNER_PID, TCP_TABLE_OWNER_PID_CONNECTIONS, UDP_TABLE_OWNER_PID,
    },
};

const AF_INET: u32 = 2;
const AF_INET6: u32 = 23;
const WORD_BYTES: usize = size_of::<u32>();
const MAX_TABLE_BYTES: usize = 16 * 1024 * 1024;

struct TableLayout {
    start: usize,
    stride: usize,
    pid: usize,
    discriminator: usize,
}

impl TableLayout {
    const fn new<Row>(start: usize, pid: usize, discriminator: usize) -> Self {
        Self {
            start: start / WORD_BYTES,
            stride: size_of::<Row>() / WORD_BYTES,
            pid: pid / WORD_BYTES,
            discriminator: discriminator / WORD_BYTES,
        }
    }

    fn count(
        &self,
        table: &[u32],
        accept: impl Fn(u32) -> bool,
        counts: &mut HashMap<usize, u32>,
    ) -> Option<()> {
        let rows = *table.first()? as usize;
        let end = self.start.checked_add(rows.checked_mul(self.stride)?)?;
        for row in table.get(self.start..end)?.chunks_exact(self.stride) {
            let pid = row[self.pid] as usize;
            if pid != 0 && accept(row[self.discriminator]) {
                *counts.entry(pid).or_default() += 1;
            }
        }
        Some(())
    }
}

const TCP_V4: TableLayout = TableLayout::new::<MIB_TCPROW_OWNER_PID>(
    offset_of!(MIB_TCPTABLE_OWNER_PID, table),
    offset_of!(MIB_TCPROW_OWNER_PID, dwOwningPid),
    offset_of!(MIB_TCPROW_OWNER_PID, dwState),
);
const TCP_V6: TableLayout = TableLayout::new::<MIB_TCP6ROW_OWNER_PID>(
    offset_of!(MIB_TCP6TABLE_OWNER_PID, table),
    offset_of!(MIB_TCP6ROW_OWNER_PID, dwOwningPid),
    offset_of!(MIB_TCP6ROW_OWNER_PID, dwState),
);
const UDP_V4: TableLayout = TableLayout::new::<MIB_UDPROW_OWNER_PID>(
    offset_of!(MIB_UDPTABLE_OWNER_PID, table),
    offset_of!(MIB_UDPROW_OWNER_PID, dwOwningPid),
    offset_of!(MIB_UDPROW_OWNER_PID, dwLocalPort),
);
const UDP_V6: TableLayout = TableLayout::new::<MIB_UDP6ROW_OWNER_PID>(
    offset_of!(MIB_UDP6TABLE_OWNER_PID, table),
    offset_of!(MIB_UDP6ROW_OWNER_PID, dwOwningPid),
    offset_of!(MIB_UDP6ROW_OWNER_PID, dwLocalPort),
);

pub(super) fn endpoints() -> Option<HashMap<usize, u32>> {
    let mut buffer = vec![0_u32; 1024];
    let mut counts = HashMap::new();
    for (family, tcp, udp) in [(AF_INET, TCP_V4, UDP_V4), (AF_INET6, TCP_V6, UDP_V6)] {
        let table = read_table(&mut buffer, |table, size| {
            // SAFETY: read_table supplies a writable, aligned buffer and its size.
            unsafe {
                GetExtendedTcpTable(table, size, 0, family, TCP_TABLE_OWNER_PID_CONNECTIONS, 0)
            }
        })?;
        tcp.count(
            table,
            |state| state == MIB_TCP_STATE_ESTAB as u32,
            &mut counts,
        )?;
        let table = read_table(&mut buffer, |table, size| {
            // SAFETY: read_table supplies a writable, aligned buffer and its size.
            unsafe { GetExtendedUdpTable(table, size, 0, family, UDP_TABLE_OWNER_PID, 0) }
        })?;
        udp.count(table, |port| port & 0xFFFF != 0, &mut counts)?;
    }
    Some(counts)
}

fn read_table(
    buffer: &mut Vec<u32>,
    query: impl Fn(*mut c_void, *mut u32) -> u32,
) -> Option<&[u32]> {
    for _ in 0..4 {
        let capacity = size_of_val(buffer.as_slice());
        let mut bytes = capacity as u32;
        let result = query(buffer.as_mut_ptr().cast(), &mut bytes);
        let bytes = bytes as usize;
        if result == 0 {
            return buffer.get(..bytes / WORD_BYTES);
        }
        if result != ERROR_INSUFFICIENT_BUFFER || bytes <= capacity || bytes > MAX_TABLE_BYTES {
            return None;
        }
        buffer.resize(
            capacity
                .saturating_mul(2)
                .max(bytes)
                .min(MAX_TABLE_BYTES)
                .div_ceil(WORD_BYTES),
            0,
        );
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{TcpListener, TcpStream, UdpSocket};

    #[test]
    fn established_loopback_pair_and_bound_udp_belong_to_current_pid() {
        let pid = std::process::id() as usize;
        let baseline = endpoints().unwrap().get(&pid).copied().unwrap_or_default();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (server, _) = listener.accept().unwrap();
        let udp = UdpSocket::bind("127.0.0.1:0").unwrap();
        assert_eq!(endpoints().unwrap().get(&pid), Some(&(baseline + 3)));
        drop((listener, client, server, udp));
    }

    #[test]
    fn table_count_rejects_truncated_headers() {
        assert!(
            TCP_V6
                .count(&[2, 0], |_| true, &mut HashMap::new())
                .is_none()
        );
    }
}
