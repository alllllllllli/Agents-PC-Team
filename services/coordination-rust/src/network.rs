use std::{collections::HashSet, net::IpAddr};

use serde::Serialize;
use serde_json::{Value, json};
use uuid::Uuid;

const MAX_CANDIDATES: usize = 64;

#[derive(Default)]
pub(crate) struct LocalNetwork {
    instance: Option<String>,
    candidates: Vec<Candidate>,
}

#[derive(Serialize)]
struct Candidate {
    address: IpAddr,
    port: u16,
}

impl LocalNetwork {
    pub(crate) fn from_config(addresses: Option<&str>, port: Option<&str>) -> Result<Self, String> {
        let (addresses, port) = match (addresses, port) {
            (None, None) => return Ok(Self::default()),
            (Some(addresses), Some(port)) => (addresses, port),
            _ => {
                return Err(
                    "Set both AGENTS_PC_TEAM_LAN_ADDRESSES and AGENTS_PC_TEAM_LAN_PORT for the HTTPS reverse proxy".into(),
                );
            }
        };
        let port = port
            .trim()
            .parse::<u16>()
            .ok()
            .filter(|port| *port != 0)
            .ok_or("AGENTS_PC_TEAM_LAN_PORT must be an HTTPS proxy port from 1 to 65535")?;
        let mut candidates = Vec::new();
        let mut seen = HashSet::new();
        for address in addresses.split(',') {
            let address = address
                .trim()
                .parse::<IpAddr>()
                .ok()
                .filter(|address| private_address(*address))
                .ok_or("AGENTS_PC_TEAM_LAN_ADDRESSES must contain comma-separated private IP addresses")?;
            if seen.insert(address) {
                if candidates.len() == MAX_CANDIDATES {
                    return Err(format!(
                        "AGENTS_PC_TEAM_LAN_ADDRESSES supports up to {MAX_CANDIDATES} distinct addresses"
                    ));
                }
                candidates.push(Candidate { address, port });
            }
        }
        Ok(Self {
            instance: Some(Uuid::new_v4().to_string()),
            candidates,
        })
    }

    pub(crate) fn instance(&self) -> Option<&str> {
        self.instance.as_deref()
    }

    pub(crate) fn discovery(&self) -> Value {
        json!({"instance": self.instance(), "candidates": self.candidates})
    }
}

fn private_address(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(ip) => {
            let [first, second, _, _] = ip.octets();
            ip.is_private() || (first == 100 && (64..=127).contains(&second))
        }
        IpAddr::V6(ip) => ip.is_unique_local(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn advertises_one_instance_and_canonical_https_candidates() {
        let network = LocalNetwork::from_config(
            Some(" 192.168.1.4, fd00:0::4,fd00::4,100.127.1.4 "),
            Some("443"),
        )
        .unwrap();
        let discovery = network.discovery();
        let instance = network.instance().unwrap();
        assert!(Uuid::parse_str(instance).is_ok());
        assert_eq!(discovery["instance"], instance);
        assert_eq!(
            discovery["candidates"],
            json!([
                {"address": "192.168.1.4", "port": 443},
                {"address": "fd00::4", "port": 443},
                {"address": "100.127.1.4", "port": 443},
            ])
        );
    }

    #[test]
    fn default_disables_discovery_and_partial_proxy_configuration_fails() {
        let network = LocalNetwork::from_config(None, None).unwrap();
        assert_eq!(network.instance(), None);
        assert_eq!(
            network.discovery(),
            json!({"instance": null, "candidates": []})
        );
        assert!(LocalNetwork::from_config(None, Some("443")).is_err());
        assert!(LocalNetwork::from_config(Some("10.2.3.4"), None).is_err());
        for port in ["", "0", "65536", "https"] {
            assert!(LocalNetwork::from_config(Some("10.2.3.4"), Some(port)).is_err());
        }
    }

    #[test]
    fn rejects_addresses_outside_supported_private_ranges() {
        for address in [
            "",
            "10.2.3.4,",
            "127.0.0.1",
            "0.0.0.0",
            "169.254.1.4",
            "100.128.1.4",
            "8.8.8.8",
            "www.example.com",
            "192.168.1.4:443",
            "[fd00::4]",
            "::1",
            "fe80::4",
            "::ffff:10.2.3.4",
        ] {
            assert!(
                LocalNetwork::from_config(Some(address), Some("443")).is_err(),
                "{address}"
            );
        }
        let addresses = (1..=65)
            .map(|host| format!("10.2.3.{host}"))
            .collect::<Vec<_>>()
            .join(",");
        assert!(LocalNetwork::from_config(Some(&addresses), Some("443")).is_err());
    }
}
