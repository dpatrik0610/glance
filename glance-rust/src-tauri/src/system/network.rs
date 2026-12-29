use serde::Serialize;
use std::{
    io,
    net::{Ipv4Addr, Ipv6Addr},
    ptr,
    time::Instant,
};
use tauri::async_runtime::spawn_blocking;
use windows_core::PCWSTR;
use windows_sys::Win32::{
    Foundation::{ERROR_BUFFER_OVERFLOW, ERROR_NO_DATA, INVALID_HANDLE_VALUE},
    NetworkManagement::{
        Dns::{
            DNS_QUERY_BYPASS_CACHE, DNS_QUERY_NO_MULTICAST, DNS_TYPE_A, DnsFree, DnsFreeRecordList,
            DnsQuery_W,
        },
        IpHelper::{
            GAA_FLAG_INCLUDE_GATEWAYS, GAA_FLAG_SKIP_ANYCAST, GAA_FLAG_SKIP_MULTICAST,
            GetAdaptersAddresses, GetBestRoute, ICMP_ECHO_REPLY, IF_TYPE_SOFTWARE_LOOPBACK,
            IP_ADAPTER_ADDRESSES_LH, IP_SUCCESS, IcmpCloseHandle, IcmpCreateFile, IcmpSendEcho,
            MIB_IPFORWARDROW,
        },
        Ndis::IfOperStatusUp,
    },
    Networking::WinSock::{
        AF_INET, AF_INET6, AF_UNSPEC, SOCKADDR_IN, SOCKADDR_IN6, SOCKET_ADDRESS,
    },
};

use super::process_network::{Connection, connections};

#[derive(Serialize)]
pub(crate) struct Adapter {
    id: u32,
    name: String,
    detail: String,
    fields: Vec<Field>,
}

#[derive(Serialize)]
struct Field {
    label: &'static str,
    values: Vec<String>,
}

#[derive(Serialize)]
pub(crate) struct Latency {
    internet: Option<u32>,
    router: Option<u32>,
}

const INTERNET: u32 = u32::from_ne_bytes([1, 1, 1, 1]);

fn ping(destination: u32) -> Option<u32> {
    let payload = [0_u8; 32];
    // ICMP needs the reply header, echoed bytes and room for an ICMP error.
    let mut buffer = [0_u64; 16];
    // SAFETY: IcmpSendEcho completes synchronously. Both buffers outlive it and
    // the reply buffer is aligned and large enough for ICMP_ECHO_REPLY.
    unsafe {
        let handle = IcmpCreateFile();
        if handle == INVALID_HANDLE_VALUE {
            return None;
        }
        let count = IcmpSendEcho(
            handle,
            destination,
            payload.as_ptr().cast(),
            payload.len() as u16,
            ptr::null(),
            buffer.as_mut_ptr().cast(),
            size_of_val(&buffer) as u32,
            1000,
        );
        IcmpCloseHandle(handle);
        if count == 0 {
            return None;
        }
        let reply = &*buffer.as_ptr().cast::<ICMP_ECHO_REPLY>();
        (reply.Status == IP_SUCCESS).then_some(reply.RoundTripTime)
    }
}

pub(crate) fn internet_ping() -> Option<u32> {
    ping(INTERNET)
}

fn router_ping() -> Option<u32> {
    let mut route = MIB_IPFORWARDROW::default();
    // SAFETY: route is writable. Windows picks the current interface to 1.1.1.1.
    if unsafe { GetBestRoute(INTERNET, 0, &mut route) } != 0 || route.dwForwardNextHop == 0 {
        return None;
    }
    ping(route.dwForwardNextHop)
}

#[tauri::command]
pub(crate) async fn network_latency() -> Result<Latency, String> {
    let internet = spawn_blocking(internet_ping);
    let router = spawn_blocking(router_ping);
    Ok(Latency {
        internet: internet.await.map_err(|e| e.to_string())?,
        router: router.await.map_err(|e| e.to_string())?,
    })
}

#[tauri::command]
pub(crate) async fn network_dns() -> Result<Option<u64>, String> {
    spawn_blocking(|| {
        let mut records = ptr::null_mut();
        let start = Instant::now();
        // SAFETY: The name is static, and Windows owns the returned list until DnsFree.
        unsafe {
            let status = DnsQuery_W(
                windows_sys::w!("ipinfo.io."),
                DNS_TYPE_A,
                DNS_QUERY_BYPASS_CACHE | DNS_QUERY_NO_MULTICAST,
                ptr::null_mut(),
                &mut records,
                ptr::null_mut(),
            );
            let elapsed = start.elapsed().as_millis() as u64;
            if records.is_null() {
                return None;
            }
            DnsFree(records.cast(), DnsFreeRecordList);
            (status == 0).then_some(elapsed)
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn network_connections() -> Result<Vec<Connection>, String> {
    spawn_blocking(connections)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Could not read Windows TCP connections.".into())
}

#[tauri::command]
pub(crate) async fn network_adapters() -> Result<Vec<Adapter>, String> {
    spawn_blocking(adapters)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

fn adapters() -> io::Result<Vec<Adapter>> {
    let mut size = 15 * 1024;
    for _ in 0..4 {
        let mut buffer = vec![0_u64; (size as usize).div_ceil(8)];
        let head = buffer.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
        // SAFETY: GetAdaptersAddresses populates a linked list within this aligned buffer.
        let result = unsafe {
            GetAdaptersAddresses(
                AF_UNSPEC.into(),
                GAA_FLAG_INCLUDE_GATEWAYS | GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST,
                ptr::null(),
                head,
                &mut size,
            )
        };
        match result {
            ERROR_BUFFER_OVERFLOW if size <= 16 * 1024 * 1024 => continue,
            ERROR_NO_DATA => return Ok(Vec::new()),
            0 => {}
            code => return Err(io::Error::from_raw_os_error(code as i32)),
        }
        let mut rows = Vec::new();
        let mut current = head;
        // SAFETY: The successful query supplies valid list nodes, addresses and
        // NUL-terminated strings until buffer is dropped. Only owned values escape.
        unsafe {
            while let Some(row) = current.as_ref() {
                current = row.Next;
                if row.OperStatus == IfOperStatusUp
                    && row.IfType != IF_TYPE_SOFTWARE_LOOPBACK
                    && !row.FirstUnicastAddress.is_null()
                {
                    rows.push(describe(row));
                }
            }
        }
        rows.sort_by_key(|row| !row.fields.iter().any(|field| field.label == "Gateway"));
        return Ok(rows);
    }
    Err(io::Error::other(
        "Windows network adapters changed while reading.",
    ))
}

unsafe fn describe(row: &IP_ADAPTER_ADDRESSES_LH) -> Adapter {
    let mut fields = ["IPv4", "IPv6", "Gateway", "DNS", "MAC"].map(|label| Field {
        label,
        values: Vec::new(),
    });
    let [ipv4, ipv6, gateways, servers, mac] = &mut fields;
    // SAFETY: The caller holds the Windows adapter allocation for the entire traversal.
    let (index, name, description) = unsafe {
        let mut unicast = row.FirstUnicastAddress;
        while let Some(node) = unicast.as_ref() {
            if let Some(socket) = node.Address.lpSockaddr.as_ref() {
                let field = if socket.sa_family == AF_INET {
                    &mut *ipv4
                } else {
                    &mut *ipv6
                };
                field.add_address(node.Address);
            }
            unicast = node.Next;
        }
        let mut gateway = row.FirstGatewayAddress;
        while let Some(node) = gateway.as_ref() {
            gateways.add_address(node.Address);
            gateway = node.Next;
        }
        let mut dns = row.FirstDnsServerAddress;
        while let Some(node) = dns.as_ref() {
            servers.add_address(node.Address);
            dns = node.Next;
        }
        let text = |ptr: *mut u16| {
            if ptr.is_null() {
                String::new()
            } else {
                String::from_utf16_lossy(PCWSTR(ptr).as_wide())
            }
        };
        (
            row.Anonymous1.Anonymous.IfIndex,
            text(row.FriendlyName),
            text(row.Description),
        )
    };
    if row.PhysicalAddressLength == 6 {
        let [a, b, c, d, e, f, _, _] = row.PhysicalAddress;
        mac.values
            .push(format!("{a:02X}:{b:02X}:{c:02X}:{d:02X}:{e:02X}:{f:02X}"));
    }
    let bps = row.ReceiveLinkSpeed;
    let detail = match bps {
        0 | u64::MAX => description,
        1_000_000_000.. => format!("{description} · {} Gbps", (bps as f64 / 1e8).round() / 10.0),
        _ => format!("{description} · {:.0} Mbps", bps as f64 / 1e6),
    };
    Adapter {
        id: if index == 0 { row.Ipv6IfIndex } else { index },
        name,
        detail,
        fields: fields
            .into_iter()
            .filter(|field| !field.values.is_empty())
            .collect(),
    }
}

impl Field {
    unsafe fn add_address(&mut self, socket: SOCKET_ADDRESS) {
        // SAFETY: The caller holds the adapter list containing this socket.
        if let Some(ip) = unsafe { address(socket, self.label) }
            && !self.values.contains(&ip)
        {
            self.values.push(ip);
        }
    }
}

unsafe fn address(socket: SOCKET_ADDRESS, kind: &str) -> Option<String> {
    let ptr = socket.lpSockaddr;
    let len = socket.iSockaddrLength;
    // SAFETY: The caller holds the backing adapter buffer. The socket family and
    // length determine the layout, with union fields read as network-order bytes.
    unsafe {
        match ptr.as_ref()?.sa_family {
            AF_INET if len >= size_of::<SOCKADDR_IN>() as i32 => {
                let addr = (*ptr.cast::<SOCKADDR_IN>()).sin_addr.S_un.S_addr;
                Some(Ipv4Addr::from(addr.to_ne_bytes()).to_string())
            }
            AF_INET6 if len >= size_of::<SOCKADDR_IN6>() as i32 => {
                let socket = &*ptr.cast::<SOCKADDR_IN6>();
                let ip = Ipv6Addr::from(socket.sin6_addr.u.Byte);
                if (kind == "IPv6" && ip.is_unicast_link_local())
                    || (kind == "DNS" && ip.segments()[0] & 0xffc0 == 0xfec0)
                {
                    return None;
                }
                let scope = socket.Anonymous.sin6_scope_id;
                Some(if scope == 0 {
                    ip.to_string()
                } else {
                    format!("{ip}%{scope}")
                })
            }
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loopback_icmp_returns_a_reply() {
        assert!(ping(u32::from_ne_bytes(Ipv4Addr::LOCALHOST.octets())).is_some());
    }

    #[test]
    fn active_adapters_have_ordered_nonempty_details() {
        let mut non_gateway = false;
        for row in adapters().unwrap() {
            for field in &row.fields {
                assert!(!field.values.is_empty());
            }
            let gateway = row.fields.iter().any(|f| f.label == "Gateway");
            assert!(!gateway || !non_gateway);
            non_gateway |= !gateway;
        }
    }
}
