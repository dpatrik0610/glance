use std::{
    collections::HashMap,
    ffi::c_void,
    mem::offset_of,
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
};

use windows_sys::Win32::{
    Foundation::ERROR_INSUFFICIENT_BUFFER,
    NetworkManagement::IpHelper::{
        GetExtendedTcpTable, GetExtendedUdpTable, MIB_TCP_STATE_ESTAB, MIB_TCP6ROW_OWNER_PID,
        MIB_TCP6TABLE_OWNER_PID, MIB_TCPROW_OWNER_PID, MIB_TCPTABLE_OWNER_PID,
        MIB_UDP6ROW_OWNER_PID, MIB_UDP6TABLE_OWNER_PID, MIB_UDPROW_OWNER_PID,
        MIB_UDPTABLE_OWNER_PID, TCP_TABLE_OWNER_PID_CONNECTIONS, TCP_TABLE_OWNER_PID_LISTENER,
        UDP_TABLE_OWNER_PID,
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

    fn entries<'a>(&self, table: &'a [u32]) -> Option<impl Iterator<Item = (usize, &'a [u32])>> {
        let rows = *table.first()? as usize;
        let end = self.start.checked_add(rows.checked_mul(self.stride)?)?;
        Some(
            table
                .get(self.start..end)?
                .chunks_exact(self.stride)
                .filter_map(|row| {
                    let pid = row[self.pid] as usize;
                    (pid != 0).then_some((pid, row))
                }),
        )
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

fn tcp_rows(
    buffer: &mut Vec<u32>,
    listeners: bool,
    mut visit: impl FnMut(usize, u32, &[u32]),
) -> Option<()> {
    let class = if listeners {
        TCP_TABLE_OWNER_PID_LISTENER
    } else {
        TCP_TABLE_OWNER_PID_CONNECTIONS
    };
    for (family, tcp) in [(AF_INET, TCP_V4), (AF_INET6, TCP_V6)] {
        let table = read_table(buffer, |table, size| {
            // SAFETY: read_table supplies a writable, aligned buffer and its size.
            unsafe { GetExtendedTcpTable(table, size, 0, family, class, 0) }
        })?;
        for (pid, row) in tcp.entries(table)? {
            if listeners || row[tcp.discriminator] == MIB_TCP_STATE_ESTAB as u32 {
                visit(pid, family, row);
            }
        }
    }
    Some(())
}

pub(super) fn endpoints() -> Option<HashMap<usize, u32>> {
    let mut buffer = vec![0_u32; 1024];
    let mut counts = HashMap::new();
    tcp_rows(&mut buffer, false, |pid, _, _| {
        *counts.entry(pid).or_default() += 1
    })?;
    for (family, udp) in [(AF_INET, UDP_V4), (AF_INET6, UDP_V6)] {
        let table = read_table(&mut buffer, |table, size| {
            // SAFETY: read_table supplies a writable, aligned buffer and its size.
            unsafe { GetExtendedUdpTable(table, size, 0, family, UDP_TABLE_OWNER_PID, 0) }
        })?;
        for (pid, row) in udp.entries(table)? {
            if row[udp.discriminator] & 0xFFFF != 0 {
                *counts.entry(pid).or_default() += 1;
            }
        }
    }
    Some(counts)
}

#[derive(serde::Serialize)]
pub(crate) struct Connection {
    pid: usize,
    process: String,
    remote: String,
    port: u16,
}

pub(super) fn listeners(mut visit: impl FnMut(usize, String, u16)) -> Option<()> {
    tcp_rows(&mut vec![0; 1024], true, |pid, family, row| {
        let (address, port) = endpoint(family, row, true);
        visit(pid, address.to_string(), port);
    })
}

fn endpoint(family: u32, row: &[u32], local: bool) -> (IpAddr, u16) {
    let (address, port) = if family == AF_INET {
        let addr = row[(if local {
            offset_of!(MIB_TCPROW_OWNER_PID, dwLocalAddr)
        } else {
            offset_of!(MIB_TCPROW_OWNER_PID, dwRemoteAddr)
        }) / WORD_BYTES];
        (
            IpAddr::V4(Ipv4Addr::from(addr.to_ne_bytes())),
            row[(if local {
                offset_of!(MIB_TCPROW_OWNER_PID, dwLocalPort)
            } else {
                offset_of!(MIB_TCPROW_OWNER_PID, dwRemotePort)
            }) / WORD_BYTES],
        )
    } else {
        let index = (if local {
            offset_of!(MIB_TCP6ROW_OWNER_PID, ucLocalAddr)
        } else {
            offset_of!(MIB_TCP6ROW_OWNER_PID, ucRemoteAddr)
        }) / WORD_BYTES;
        let mut addr = [0; 16];
        for (bytes, word) in addr
            .as_chunks_mut::<WORD_BYTES>()
            .0
            .iter_mut()
            .zip(&row[index..])
        {
            *bytes = word.to_ne_bytes();
        }
        (
            Ipv6Addr::from(addr).to_canonical(),
            row[(if local {
                offset_of!(MIB_TCP6ROW_OWNER_PID, dwLocalPort)
            } else {
                offset_of!(MIB_TCP6ROW_OWNER_PID, dwRemotePort)
            }) / WORD_BYTES],
        )
    };
    (address, u16::from_be(port as u16))
}

fn remote(family: u32, row: &[u32]) -> Option<(String, u16)> {
    let (address, port) = endpoint(family, row, false);
    if address.is_loopback() || port == 0 {
        return None;
    }
    let remote = match address {
        IpAddr::V4(ip) => ip.to_string(),
        IpAddr::V6(ip) => format!("[{ip}]"),
    };
    Some((remote, port))
}

pub(super) fn connections() -> Option<Vec<Connection>> {
    let mut connections = Vec::new();
    let mut names = HashMap::new();
    tcp_rows(&mut vec![0; 1024], false, |pid, family, row| {
        if let Some((remote, port)) = remote(family, row) {
            names.entry(pid).or_insert_with(|| "?".to_owned());
            connections.push(Connection {
                pid,
                process: String::new(),
                remote,
                port,
            });
        }
    })?;
    if connections.is_empty() {
        return Some(connections);
    }
    super::processes::visit_processes(&mut Vec::new(), |_, pid, name| {
        if let Some(value) = names.get_mut(&pid) {
            name.clone_into(value);
        }
    });
    for connection in &mut connections {
        connection.process.clone_from(&names[&connection.pid]);
    }
    for name in names.values_mut() {
        *name = name.to_lowercase();
    }
    connections.sort_unstable_by(|a, b| {
        names[&a.pid]
            .cmp(&names[&b.pid])
            .then_with(|| a.remote.cmp(&b.remote))
    });
    Some(connections)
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
        let port = listener.local_addr().unwrap().port();
        assert!(
            !connections()
                .unwrap()
                .iter()
                .any(|c| c.pid == pid && c.port == port && c.remote == "127.0.0.1")
        );
        let rows = super::super::ports::snapshot().unwrap();
        let own = rows
            .iter()
            .find(|r| r.pid == pid && r.port == port)
            .unwrap();
        assert_eq!(own.addresses, ["127.0.0.1"]);
        assert!(own.created.is_none(), "must not offer to terminate Glance");
        drop((listener, client, server, udp));
    }

    #[test]
    fn decodes_remote_ports_and_filters_ipv4_mapped_loopback() {
        let mut row = vec![0; TCP_V4.stride];
        row[offset_of!(MIB_TCPROW_OWNER_PID, dwRemoteAddr) / WORD_BYTES] =
            u32::from_ne_bytes([203, 0, 113, 42]);
        row[offset_of!(MIB_TCPROW_OWNER_PID, dwRemotePort) / WORD_BYTES] = 443_u16.to_be().into();
        assert_eq!(remote(AF_INET, &row), Some(("203.0.113.42".into(), 443)));

        let mut row = vec![0; TCP_V6.stride];
        let index = offset_of!(MIB_TCP6ROW_OWNER_PID, ucRemoteAddr) / WORD_BYTES;
        row[index + 2] = u32::from_ne_bytes([0, 0, 255, 255]);
        row[index + 3] = u32::from_ne_bytes([127, 0, 0, 1]);
        row[offset_of!(MIB_TCP6ROW_OWNER_PID, dwRemotePort) / WORD_BYTES] = 80_u16.to_be().into();
        assert_eq!(remote(AF_INET6, &row), None);
        row[index + 3] = u32::from_ne_bytes([192, 0, 2, 1]);
        assert_eq!(remote(AF_INET6, &row), Some(("192.0.2.1".into(), 80)));
    }

    #[test]
    fn table_count_rejects_truncated_headers() {
        assert!(TCP_V6.entries(&[2, 0]).is_none());
    }
}
