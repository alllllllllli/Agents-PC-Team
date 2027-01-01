use std::{
    mem::size_of,
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
    ptr,
};

use windows_sys::Win32::{
    Foundation::{ERROR_BUFFER_OVERFLOW, NO_ERROR},
    NetworkManagement::{
        IpHelper::{
            GAA_FLAG_SKIP_ANYCAST, GAA_FLAG_SKIP_DNS_SERVER, GAA_FLAG_SKIP_MULTICAST,
            GetAdaptersAddresses, IF_TYPE_SOFTWARE_LOOPBACK, IP_ADAPTER_ADDRESSES_LH,
        },
        Ndis::IfOperStatusUp,
    },
    Networking::WinSock::{
        AF_INET, AF_INET6, AF_UNSPEC, IpDadStatePreferred, SOCKADDR, SOCKADDR_IN, SOCKADDR_IN6,
        SOCKET_ADDRESS,
    },
};

use super::InterfaceAddress;

pub(super) fn active_addresses() -> Vec<InterfaceAddress> {
    let mut size = 15_000u32;
    let flags = GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER;
    for _ in 0..3 {
        let mut buffer = vec![0u64; (size as usize).div_ceil(size_of::<u64>())];
        let mut adapter = buffer.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
        // All returned pointers refer to the aligned caller-owned buffer, which
        // stays alive until the address list has been copied.
        let result = unsafe {
            GetAdaptersAddresses(u32::from(AF_UNSPEC), flags, ptr::null(), adapter, &mut size)
        };
        if result == ERROR_BUFFER_OVERFLOW {
            continue;
        }
        if result != NO_ERROR {
            return Vec::new();
        }
        let mut addresses = Vec::new();
        unsafe {
            while let Some(item) = adapter.as_ref() {
                if item.OperStatus == IfOperStatusUp && item.IfType != IF_TYPE_SOFTWARE_LOOPBACK {
                    let mut unicast = item.FirstUnicastAddress;
                    while let Some(entry) = unicast.as_ref() {
                        if entry.DadState == IpDadStatePreferred
                            && let Some(address) = ip_address(entry.Address)
                        {
                            addresses.push(InterfaceAddress {
                                address,
                                prefix: entry.OnLinkPrefixLength,
                            });
                        }
                        unicast = entry.Next;
                    }
                }
                adapter = item.Next;
            }
        }
        return addresses;
    }
    Vec::new()
}

unsafe fn ip_address(socket: SOCKET_ADDRESS) -> Option<IpAddr> {
    let pointer = socket.lpSockaddr;
    let length = usize::try_from(socket.iSockaddrLength).ok()?;
    if pointer.is_null() || length < size_of::<SOCKADDR>() {
        return None;
    }
    // Windows provides the corresponding initialized sockaddr for each family.
    unsafe {
        match (*pointer).sa_family {
            AF_INET if length >= size_of::<SOCKADDR_IN>() => {
                let octets = (*pointer.cast::<SOCKADDR_IN>())
                    .sin_addr
                    .S_un
                    .S_addr
                    .to_ne_bytes();
                Some(Ipv4Addr::from(octets).into())
            }
            AF_INET6 if length >= size_of::<SOCKADDR_IN6>() => {
                let octets = (*pointer.cast::<SOCKADDR_IN6>()).sin6_addr.u.Byte;
                Some(Ipv6Addr::from(octets).into())
            }
            _ => None,
        }
    }
}
