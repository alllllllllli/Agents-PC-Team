use std::{
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use reqwest::header::HeaderValue;
use reqwest::{Client, ClientBuilder, Url, redirect::Policy};
use serde::Deserialize;
use serde_json::Value;

use crate::{Authorization, Connection, Coordination, RequestError};

#[cfg(windows)]
mod windows_interfaces;

const PROBE_INTERVAL: Duration = Duration::from_secs(20);
const MAX_LAN_PROBES: usize = 3;
const COORDINATION_SERVICE: &str = "Agents-PC Team coordination";

#[derive(Default)]
pub(super) struct LanRoute {
    state: Mutex<RouteState>,
}

#[derive(Default)]
struct RouteState {
    selected: Option<Arc<LanTarget>>,
    probe_after: Option<Instant>,
    probing: bool,
}

// Reset in-flight state even when a Tauri request is cancelled.
struct ProbeGuard<'a>(&'a Mutex<RouteState>);

impl Drop for ProbeGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut state) = self.0.lock() {
            state.probing = false;
        }
    }
}

#[derive(Clone, Copy, Deserialize)]
struct Candidate {
    address: IpAddr,
    port: u16,
}

pub(super) struct LanTarget {
    client: Client,
    endpoint: Url,
    authority: HeaderValue,
    instance: String,
    candidate: Candidate,
    source: IpAddr,
}

impl LanTarget {
    fn new(origin: &Url, candidate: Candidate, source: IpAddr, instance: String) -> Option<Self> {
        Self::build(origin, candidate, source, instance, Client::builder())
    }

    fn build(
        origin: &Url,
        candidate: Candidate,
        source: IpAddr,
        instance: String,
        builder: ClientBuilder,
    ) -> Option<Self> {
        let host = origin.domain()?;
        let mut endpoint = origin.clone();
        endpoint.set_port(Some(candidate.port)).ok()?;
        let client = builder
            .resolve(host, SocketAddr::new(candidate.address, candidate.port))
            .local_address(source)
            .no_proxy()
            .http1_only()
            .redirect(Policy::none())
            .retry(reqwest::retry::never())
            .min_tls_version(reqwest::tls::Version::TLS_1_2)
            .connect_timeout(Duration::from_millis(1200))
            .timeout(Duration::from_secs(8))
            .build()
            .ok()?;
        let authority = match origin.port() {
            Some(port) => format!("{host}:{port}"),
            None => host.to_owned(),
        };
        let authority = HeaderValue::from_str(&authority).ok()?;
        Some(Self {
            client,
            endpoint,
            authority,
            instance,
            candidate,
            source,
        })
    }

    pub(super) async fn request(
        &self,
        path: &str,
        authorization: Authorization<'_>,
        body: Option<Value>,
    ) -> Result<Value, RequestError> {
        Coordination::request_with(
            &self.client,
            &self.endpoint,
            path,
            authorization,
            body,
            Some(self.authority.clone()),
        )
        .await
    }

    async fn matches_instance(&self) -> bool {
        self.request("/health", Authorization::None, None)
            .await
            .is_ok_and(|health| {
                health["service"].as_str() == Some(COORDINATION_SERVICE)
                    && health["lan_instance"].as_str() == Some(self.instance.as_str())
            })
    }
}

impl LanRoute {
    pub(super) async fn select(
        &self,
        coordination: &Coordination,
        connection: &Connection,
    ) -> Option<Arc<LanTarget>> {
        let origin = &connection.endpoint;
        // reqwest applies DNS overrides to domain names only. Keep IP literals
        // and loopback development endpoints on their configured route.
        if origin.scheme() != "https" || origin.domain()? == "localhost" {
            return None;
        }
        let (current, probe) = {
            let mut state = self.state.lock().ok()?;
            let now = Instant::now();
            if state.probing {
                return None;
            }
            let probe = state.probe_after.is_none_or(|after| after <= now);
            if probe {
                state.probe_after = Some(now + PROBE_INTERVAL);
                state.probing = true;
            }
            (
                state.selected.clone(),
                probe.then(|| ProbeGuard(&self.state)),
            )
        };
        if probe.is_none() && current.is_none() {
            return None;
        }

        let interfaces = tauri::async_runtime::spawn_blocking(active_addresses)
            .await
            .ok()?;
        if let Some(current) = current {
            let same_link = interfaces.iter().any(|interface| {
                interface.address == current.source && interface.contains(current.candidate.address)
            });
            if same_link && (probe.is_none() || current.matches_instance().await) {
                return self.state.lock().ok()?.selected.clone();
            }
            self.invalidate(&current);
            return None;
        }

        let selected = Self::discover(coordination, connection, &interfaces).await?;
        self.state.lock().ok()?.selected = Some(selected.clone());
        Some(selected)
    }

    async fn discover(
        coordination: &Coordination,
        connection: &Connection,
        interfaces: &[InterfaceAddress],
    ) -> Option<Arc<LanTarget>> {
        if interfaces.is_empty() {
            return None;
        }
        let discovery = coordination
            .request(
                &connection.endpoint,
                "/network/local",
                Authorization::Device(&connection.token),
                None,
            )
            .await
            .ok()?;
        let instance = discovery["instance"]
            .as_str()
            .filter(|value| !value.is_empty())?;
        let candidates = discovery["candidates"].as_array()?;
        let mut tried = Vec::new();
        for candidate in candidates
            .iter()
            .filter_map(|entry| serde_json::from_value::<Candidate>(entry.clone()).ok())
        {
            let socket = SocketAddr::new(candidate.address, candidate.port);
            if candidate.port == 0 || tried.contains(&socket) {
                continue;
            }
            let source = interfaces
                .iter()
                .find(|interface| interface.contains(candidate.address))
                .map(|interface| interface.address);
            if let Some(source) = source {
                tried.push(socket);
                if let Some(target) =
                    LanTarget::new(&connection.endpoint, candidate, source, instance.to_owned())
                    && target.matches_instance().await
                {
                    return Some(Arc::new(target));
                }
                if tried.len() == MAX_LAN_PROBES {
                    break;
                }
            }
        }
        None
    }

    pub(super) fn invalidate(&self, target: &Arc<LanTarget>) {
        if let Ok(mut state) = self.state.lock()
            && state
                .selected
                .as_ref()
                .is_some_and(|current| Arc::ptr_eq(current, target))
        {
            state.selected = None;
            state.probe_after = Some(Instant::now() + PROBE_INTERVAL);
        }
    }
}

pub(super) fn saved_label(origin: &Url) -> &'static str {
    match origin.host_str() {
        Some(host)
            if host == "localhost"
                || host
                    .trim_matches(['[', ']'])
                    .parse::<IpAddr>()
                    .is_ok_and(|ip| ip.is_loopback()) =>
        {
            "local"
        }
        _ => "configured",
    }
}

#[derive(Clone, Copy)]
struct InterfaceAddress {
    address: IpAddr,
    prefix: u8,
}

impl InterfaceAddress {
    fn contains(self, candidate: IpAddr) -> bool {
        match (self.address, candidate) {
            (IpAddr::V4(local), IpAddr::V4(target)) if (1..=32).contains(&self.prefix) => {
                let [first, second, _, _] = target.octets();
                let private = target.is_private() || (first == 100 && (64..=127).contains(&second));
                let host_bits = 32 - self.prefix;
                let target = u32::from(target);
                let mask = (1u64 << host_bits) as u32 - 1;
                let subnet_host = target & mask;
                let host_address = host_bits <= 1 || (subnet_host != 0 && subnet_host != mask);
                private && host_address && u32::from(local) >> host_bits == target >> host_bits
            }
            (IpAddr::V6(local), IpAddr::V6(target)) if (1..=128).contains(&self.prefix) => {
                let host_bits = 128 - self.prefix;
                target.is_unique_local()
                    && u128::from(local) >> host_bits == u128::from(target) >> host_bits
            }
            _ => false,
        }
    }
}

fn active_addresses() -> Vec<InterfaceAddress> {
    #[cfg(windows)]
    return windows_interfaces::active_addresses();
    #[cfg(not(windows))]
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Device;

    fn on_link(local: &str, prefix: u8, candidate: &str) -> bool {
        InterfaceAddress {
            address: local.parse().unwrap(),
            prefix,
        }
        .contains(candidate.parse().unwrap())
    }

    #[test]
    fn direct_addresses_must_be_private_and_on_link() {
        assert!(on_link("172.24.112.14", 24, "172.24.112.24"));
        assert!(on_link("100.64.1.5", 24, "100.64.1.6"));
        assert!(on_link("fd00:1::1", 64, "fd00:1::2"));
        assert!(!on_link("172.24.112.14", 24, "172.24.113.24"));
        assert!(!on_link("172.24.112.14", 24, "172.24.112.255"));
        assert!(!on_link("172.24.112.14", 0, "172.24.112.24"));
        assert!(!on_link("8.8.8.8", 24, "8.8.8.1"));
        assert!(!on_link("127.0.0.1", 8, "127.0.0.1"));
        assert!(!on_link("fd00:1::1", 64, "fd00:2::2"));
        assert!(!on_link("fe80::1", 64, "fe80::2"));
    }

    #[cfg(windows)]
    #[test]
    fn windows_reports_only_active_non_loopback_interface_addresses() {
        let interfaces = active_addresses();
        if std::env::var_os("AGENTS_PC_TEAM_TEST_LAN_REAL_ADAPTER").is_some() {
            let expected: IpAddr = std::env::var("AGENTS_PC_TEAM_TEST_LAN_REAL_ADAPTER")
                .unwrap()
                .parse()
                .unwrap();
            assert!(
                interfaces
                    .iter()
                    .any(|interface| interface.address == expected)
            );
        }
        assert!(
            interfaces
                .iter()
                .all(|interface| !interface.address.is_loopback())
        );
    }

    #[test]
    fn route_keeps_https_identity_and_original_http_authority_on_another_port() {
        let origin = Url::parse("https://team.example.test:8443").unwrap();
        let candidate = Candidate {
            address: "192.168.1.2".parse().unwrap(),
            port: 443,
        };
        let target = LanTarget::new(
            &origin,
            candidate,
            "192.168.1.3".parse().unwrap(),
            "one".into(),
        )
        .unwrap();
        assert_eq!(target.endpoint.as_str(), "https://team.example.test/");
        assert_eq!(target.authority, "team.example.test:8443");
    }

    #[test]
    #[ignore = "requires an isolated HTTPS fixture"]
    fn https_route_identity_and_fallback() {
        let certificate = std::env::var_os("AGENTS_PC_TEAM_TEST_LAN_CERT").unwrap();
        let port = |kind| std::env::var(kind).unwrap().parse::<u16>().unwrap();
        let origin_port = port("AGENTS_PC_TEAM_TEST_LAN_ORIGIN_PORT");
        let candidate_port = port("AGENTS_PC_TEAM_TEST_LAN_CANDIDATE_PORT");
        let root = reqwest::Certificate::from_pem(&std::fs::read(certificate).unwrap()).unwrap();
        tauri::async_runtime::block_on(async {
            let origin = Url::parse(&format!("https://team.example.test:{origin_port}")).unwrap();
            let candidate = Candidate {
                address: "127.0.0.1".parse().unwrap(),
                port: candidate_port,
            };
            let build_target = |origin: &Url, instance: &str| {
                LanTarget::build(
                    origin,
                    candidate,
                    candidate.address,
                    instance.to_owned(),
                    Client::builder().add_root_certificate(root.clone()),
                )
                .unwrap()
            };
            let valid = Arc::new(build_target(&origin, "fixture"));
            assert!(valid.matches_instance().await);
            assert!(
                !build_target(&origin, "another-service")
                    .matches_instance()
                    .await
            );
            let wrong_name = Url::parse("https://wrong.example.test").unwrap();
            assert!(
                !build_target(&wrong_name, "fixture")
                    .matches_instance()
                    .await
            );

            let connection = Connection {
                endpoint: origin.clone(),
                token: "fixture-device-token".to_owned(),
                device: Device {
                    account_id: "fixture-account".to_owned(),
                    device_id: "fixture-device".to_owned(),
                    name: "fixture".to_owned(),
                },
                lan: Default::default(),
            };
            connection.lan.state.lock().unwrap().selected = Some(valid.clone());
            let client = Client::builder()
                .add_root_certificate(root)
                .resolve(
                    "team.example.test",
                    SocketAddr::new(candidate.address, origin_port),
                )
                .no_proxy()
                .redirect(Policy::none())
                .build()
                .unwrap();
            let coordination = Coordination {
                client,
                connection: Mutex::new(Ok(None)),
            };
            let auth = Authorization::Device(&connection.token);
            let (result, direct) = coordination
                .request_selected(&connection, Some(valid.clone()), "/demo", auth, None)
                .await
                .unwrap();
            assert_eq!(result["via"], "lan");
            assert!(direct);
            assert_eq!(result["host"], format!("team.example.test:{origin_port}"));
            assert_eq!(result["sni"], "team.example.test");
            assert_eq!(result["credential"], true);

            let (result, direct) = coordination
                .request_selected(&connection, Some(valid.clone()), "/drop-get", auth, None)
                .await
                .unwrap();
            assert_eq!(result["via"], "origin");
            assert!(!direct);
            assert!(connection.lan.state.lock().unwrap().selected.is_none());

            connection.lan.state.lock().unwrap().selected = Some(valid.clone());
            let (result, direct) = coordination
                .request_selected(&connection, Some(valid.clone()), "/gateway-get", auth, None)
                .await
                .unwrap();
            assert_eq!(result["via"], "origin");
            assert!(!direct);
            assert!(connection.lan.state.lock().unwrap().selected.is_none());

            for path in ["/html-get", "/malformed-get", "/unexpected-json-get"] {
                connection.lan.state.lock().unwrap().selected = Some(valid.clone());
                let (result, direct) = coordination
                    .request_selected(&connection, Some(valid.clone()), path, auth, None)
                    .await
                    .unwrap();
                assert_eq!(result["via"], "origin", "{path}");
                assert!(!direct, "{path}");
                assert!(connection.lan.state.lock().unwrap().selected.is_none());
            }

            connection.lan.state.lock().unwrap().selected = Some(valid.clone());
            let error = coordination
                .request_selected(&connection, Some(valid.clone()), "/denied-get", auth, None)
                .await
                .unwrap_err();
            assert_eq!(error, "Fixture device is revoked.");
            assert!(connection.lan.state.lock().unwrap().selected.is_some());

            connection.lan.state.lock().unwrap().selected = Some(valid.clone());
            let result = coordination
                .request_selected(
                    &connection,
                    Some(valid.clone()),
                    "/html-post",
                    auth,
                    Some(serde_json::json!({ "id": "write-then-html" })),
                )
                .await;
            assert!(result.is_err());
            assert!(connection.lan.state.lock().unwrap().selected.is_none());

            connection.lan.state.lock().unwrap().selected = Some(valid.clone());
            let result = coordination
                .request_selected(
                    &connection,
                    Some(valid),
                    "/drop-post",
                    auth,
                    Some(serde_json::json!({ "id": "write-once" })),
                )
                .await;
            assert!(result.is_err());
            assert!(connection.lan.state.lock().unwrap().selected.is_none());
            let result = coordination
                .request(&origin, "/counts", auth, None)
                .await
                .unwrap();
            assert_eq!(result["lan_post"], 1);
            assert_eq!(result["origin_post"], 0);
            assert_eq!(result["lan_html_post"], 1);
            assert_eq!(result["origin_html_post"], 0);
            assert_eq!(result["origin_denied_get"], 0);
            assert_eq!(result["credential_on_probe"], 0);
        });
    }
}
