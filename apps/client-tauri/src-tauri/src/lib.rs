use std::{
    net::IpAddr,
    sync::{Arc, Mutex},
    time::Duration,
};

use agents_pc_team_contracts::{CollaborationMode, Roster};
use reqwest::{Client, Url, header::HeaderValue, redirect::Policy};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::State;

#[cfg(windows)]
mod credential_store;
mod lan_route;
mod owner_customer;
mod owner_team;
mod session_index;
mod session_journal;
mod session_scan;

type Reply<T> = Result<T, String>;

#[derive(Clone)]
struct Connection {
    endpoint: Url,
    token: String,
    device: Device,
    lan: Arc<lan_route::LanRoute>,
}

struct Coordination {
    client: Client,
    connection: Mutex<Reply<Option<Connection>>>,
}

#[derive(Deserialize, Serialize)]
struct Health {
    service: String,
    implementation: Option<String>,
    version: Option<String>,
}

enum RequestError {
    Transport(&'static str),
    Gateway(String),
    Response(String),
}

impl From<RequestError> for String {
    fn from(error: RequestError) -> Self {
        match error {
            RequestError::Transport(message) => message.to_owned(),
            RequestError::Gateway(message) | RequestError::Response(message) => message,
        }
    }
}

#[derive(Deserialize)]
struct Pairing {
    account_id: String,
    device_id: String,
    token: String,
}

#[derive(Deserialize, Serialize)]
struct PairingCode {
    code: String,
    expires_at: u64,
}

#[derive(Clone, Copy)]
enum Authorization<'a> {
    None,
    Device(&'a str),
    Owner(&'a str),
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Device {
    account_id: String,
    device_id: String,
    name: String,
}

#[derive(Serialize)]
struct PairedDevice {
    endpoint: String,
    device: Device,
}

impl From<&Connection> for PairedDevice {
    fn from(connection: &Connection) -> Self {
        Self {
            endpoint: connection.endpoint.origin().ascii_serialization(),
            device: connection.device.clone(),
        }
    }
}

fn coordination_origin(input: &str) -> Reply<Url> {
    let invalid = || "请输入协调服务地址，例如 http://127.0.0.1:13090。".to_owned();
    let url = Url::parse(input.trim()).map_err(|_| invalid())?;
    if url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(invalid());
    }
    let host = url.host_str().unwrap_or_default();
    let loopback = host == "localhost"
        || host
            .trim_matches(['[', ']'])
            .parse::<IpAddr>()
            .is_ok_and(|ip| ip.is_loopback());
    if url.scheme() != "https" && !(url.scheme() == "http" && loopback) {
        return Err("其他设备只能通过 HTTPS 连接。".to_owned());
    }
    Ok(url)
}

impl Coordination {
    async fn request(
        &self,
        origin: &Url,
        path: &str,
        authorization: Authorization<'_>,
        body: Option<Value>,
    ) -> Reply<Value> {
        Ok(Self::request_with(&self.client, origin, path, authorization, body, None).await?)
    }

    async fn request_with(
        client: &Client,
        origin: &Url,
        path: &str,
        authorization: Authorization<'_>,
        body: Option<Value>,
        host: Option<HeaderValue>,
    ) -> Result<Value, RequestError> {
        let endpoint = origin.join(path).expect("static coordination path");
        let request = if let Some(body) = body {
            client.post(endpoint).json(&body)
        } else {
            client.get(endpoint)
        };
        let direct = host.is_some();
        let network_probe = path == "/network/local" || (path == "/health" && direct);
        let request = if let Some(host) = host {
            request.header(reqwest::header::HOST, host)
        } else {
            request
        };
        let request = if network_probe {
            request
                .header(reqwest::header::CACHE_CONTROL, "no-cache, no-store")
                .timeout(Duration::from_millis(900))
        } else {
            request
        };
        let credential = match authorization {
            Authorization::None => None,
            Authorization::Device(token) => Some(("x-team-device-token", token)),
            Authorization::Owner(token) => Some(("x-team-token", token)),
        };
        let request = if let Some((header, token)) = credential {
            let mut value = HeaderValue::from_str(token)
                .map_err(|_| RequestError::Response("凭据格式无效。".to_owned()))?;
            value.set_sensitive(true);
            request.header(header, value)
        } else {
            request
        };
        let mut response = request
            .send()
            .await
            .map_err(|_| RequestError::Transport("无法连接协调服务，请检查地址和连接。"))?;
        let status = response.status();
        if direct && (status.is_server_error() || status.is_redirection()) {
            return Err(RequestError::Gateway(format!(
                "局域网协调服务不可用（HTTP {status}）。"
            )));
        }
        let mut bytes = Vec::new();
        let invalid_response = |message| {
            if direct {
                RequestError::Gateway(message)
            } else {
                RequestError::Response(message)
            }
        };
        let max_response = if network_probe {
            32 * 1024
        } else {
            2 * 1024 * 1024
        };
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| RequestError::Transport("读取服务响应失败。"))?
        {
            if chunk.len() > max_response - bytes.len() {
                return Err(invalid_response("服务响应过长。".to_owned()));
            }
            bytes.extend_from_slice(&chunk);
        }
        let unknown_format =
            || invalid_response(format!("协调服务返回了未知格式（HTTP {status}）。"));
        let result: Value = serde_json::from_slice(&bytes).map_err(|_| unknown_format())?;
        if direct && result["ok"].as_bool().is_none() {
            return Err(unknown_format());
        }
        if !status.is_success() || result["ok"].as_bool() != Some(true) {
            return Err(RequestError::Response(
                result["error"]["message"]
                    .as_str()
                    .unwrap_or("协调服务拒绝了请求。")
                    .to_owned(),
            ));
        }
        Ok(result)
    }

    async fn paired_request(&self, path: &str, body: Option<Value>) -> Reply<Value> {
        let session = self.paired_connection()?;
        self.request_paired(&session, path, Authorization::Device(&session.token), body)
            .await
    }

    async fn request_paired(
        &self,
        session: &Connection,
        path: &str,
        authorization: Authorization<'_>,
        body: Option<Value>,
    ) -> Reply<Value> {
        let route = session.lan.select(self, session).await;
        let (mut response, direct) = self
            .request_selected(session, route, path, authorization, body)
            .await?;
        if path == "/team/roster"
            && let Some(object) = response.as_object_mut()
        {
            let label = if direct {
                "lan"
            } else {
                lan_route::saved_label(&session.endpoint)
            };
            object.insert("connection_route".to_owned(), json!(label));
        }
        Ok(response)
    }

    async fn request_selected(
        &self,
        session: &Connection,
        route: Option<Arc<lan_route::LanTarget>>,
        path: &str,
        authorization: Authorization<'_>,
        body: Option<Value>,
    ) -> Reply<(Value, bool)> {
        let write = body.is_some();
        if let Some(route) = route {
            match route.request(path, authorization, body).await {
                Err(error @ (RequestError::Transport(_) | RequestError::Gateway(_))) => {
                    session.lan.invalidate(&route);
                    if write {
                        return Err(error.into());
                    }
                    let response = self
                        .request(&session.endpoint, path, authorization, None)
                        .await?;
                    return Ok((response, false));
                }
                response => return Ok((response?, true)),
            }
        }
        let response = self
            .request(&session.endpoint, path, authorization, body)
            .await?;
        Ok((response, false))
    }

    fn paired_connection(&self) -> Reply<Connection> {
        self.connection
            .lock()
            .map_err(|_| "无法读取配对状态。")?
            .as_ref()
            .map_err(Clone::clone)?
            .clone()
            .ok_or_else(|| "请先配对此设备。".to_owned())
    }

    async fn health(&self, origin: &Url) -> Reply<Health> {
        let health: Health = serde_json::from_value(
            self.request(origin, "/health", Authorization::None, None)
                .await?,
        )
        .map_err(|_| "该地址未返回 Agents-PC Team 服务信息。")?;
        if health.service != "Agents-PC Team coordination" {
            return Err("该地址未运行 Agents-PC Team 协调服务。".to_owned());
        }
        Ok(health)
    }
}

#[tauri::command]
async fn check_service(state: State<'_, Coordination>, endpoint: String) -> Reply<Health> {
    state.health(&coordination_origin(&endpoint)?).await
}

#[tauri::command]
fn paired_device(state: State<'_, Coordination>) -> Reply<Option<PairedDevice>> {
    let stored = state.connection.lock().map_err(|_| "无法读取配对状态。")?;
    Ok(stored
        .as_ref()
        .map_err(Clone::clone)?
        .as_ref()
        .map(PairedDevice::from))
}

#[tauri::command]
async fn issue_pairing_code(
    state: State<'_, Coordination>,
    endpoint: String,
    owner_key: String,
) -> Reply<PairingCode> {
    let endpoint = coordination_origin(&endpoint)?;
    let owner_key = owner_key.trim();
    if owner_key.is_empty() {
        return Err("请输入当前服务的拥有者密钥。".to_owned());
    }
    state.health(&endpoint).await?;
    let response = state
        .request(
            &endpoint,
            "/devices/pair-code",
            Authorization::Owner(owner_key),
            Some(json!({})),
        )
        .await?;
    let invalid = "服务未返回有效的配对码。";
    let issued: PairingCode = serde_json::from_value(response).map_err(|_| invalid)?;
    const MAX_JS_DATE_MS: u64 = 8_640_000_000_000_000;
    if issued.code.trim().is_empty() || !(1..=MAX_JS_DATE_MS).contains(&issued.expires_at) {
        return Err(invalid.to_owned());
    }
    Ok(issued)
}

#[tauri::command]
async fn pair_device(
    state: State<'_, Coordination>,
    endpoint: String,
    code: String,
    name: String,
) -> Reply<PairedDevice> {
    let endpoint = coordination_origin(&endpoint)?;
    let name = name.trim();
    if name.is_empty()
        || name.encode_utf16().count() > 120
        || code.trim().is_empty()
        || code.len() > 128
    {
        return Err("请输入设备名称和有效的配对码。".to_owned());
    }
    state.health(&endpoint).await?;
    let body = json!({"name": name, "code": code.trim(), "platform": "windows"});
    let pairing: Pairing = serde_json::from_value(
        state
            .request(&endpoint, "/devices/pair", Authorization::None, Some(body))
            .await?,
    )
    .map_err(|_| "服务未返回完整的设备凭据。")?;
    if pairing.token.is_empty() || pairing.device_id.is_empty() || pairing.account_id.is_empty() {
        return Err("服务未返回完整的设备凭据。".to_owned());
    }
    let connection = Connection {
        endpoint,
        token: pairing.token,
        device: Device {
            account_id: pairing.account_id,
            device_id: pairing.device_id,
            name: name.to_owned(),
        },
        lan: Default::default(),
    };
    let paired = PairedDevice::from(&connection);
    let mut stored = state.connection.lock().map_err(|_| "无法保存配对状态。")?;
    #[cfg(windows)]
    credential_store::save(credential_store::TARGET, &connection)?;
    *stored = Ok(Some(connection));
    Ok(paired)
}

#[tauri::command]
fn disconnect(state: State<'_, Coordination>) -> Reply<()> {
    let mut stored = state.connection.lock().map_err(|_| "无法清除配对状态。")?;
    #[cfg(windows)]
    credential_store::delete(credential_store::TARGET)?;
    *stored = Ok(None);
    Ok(())
}

#[tauri::command]
async fn team_roster(state: State<'_, Coordination>) -> Reply<Value> {
    let response = state.paired_request("/team/roster", None).await?;
    Roster::deserialize(&response).map_err(|_| "无法读取团队列表。")?;
    Ok(response)
}

#[tauri::command]
async fn list_requests(state: State<'_, Coordination>, cursor: Option<u64>) -> Reply<Value> {
    let path = match cursor {
        Some(cursor) => format!("/customer/requests?cursor={cursor}"),
        None => "/customer/requests".to_owned(),
    };
    state.paired_request(&path, None).await
}

#[tauri::command]
async fn get_request(state: State<'_, Coordination>, request_id: String) -> Reply<Value> {
    let mut url = Url::parse("http://localhost/customer/requests/detail").expect("static URL");
    url.query_pairs_mut().append_pair("request_id", &request_id);
    let path = format!(
        "{}?{}",
        url.path(),
        url.query().expect("appended query pair")
    );
    state.paired_request(&path, None).await
}

#[tauri::command]
async fn heartbeat(state: State<'_, Coordination>) -> Reply<()> {
    state
        .paired_request("/devices/heartbeat", Some(json!({})))
        .await?;
    Ok(())
}

#[tauri::command]
async fn list_sessions(state: State<'_, Coordination>, cursor: Option<u64>) -> Reply<Value> {
    state
        .paired_request(
            &format!(
                "/session-index/changes?cursor={}&limit=100",
                cursor.unwrap_or(0)
            ),
            None,
        )
        .await
}

#[tauri::command]
async fn sync_local_sessions(
    app: tauri::AppHandle,
    state: State<'_, Coordination>,
) -> Reply<session_index::SyncResult> {
    session_index::sync_local_sessions(app, &state).await
}

#[tauri::command]
async fn send_request(
    state: State<'_, Coordination>,
    message: String,
    mode: CollaborationMode,
    client_request_id: String,
) -> Reply<Value> {
    let body = json!({"message": message.trim(), "collaboration_mode": mode, "request_id": client_request_id});
    state.paired_request("/customer/requests", Some(body)).await
}

#[tauri::command]
async fn answer_request(
    state: State<'_, Coordination>,
    request_id: String,
    clarification_id: String,
    answer: String,
) -> Reply<Value> {
    let body = json!({
        "request_id": request_id,
        "clarification_id": clarification_id,
        "answer": answer,
    });
    state
        .paired_request("/customer/requests/answer", Some(body))
        .await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let client = Client::builder()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(8))
        .build()
        .expect("could not initialize coordination HTTP client");
    #[cfg(windows)]
    let connection = credential_store::load(credential_store::TARGET);
    #[cfg(not(windows))]
    let connection = Ok(None);

    tauri::Builder::default()
        .manage(Coordination {
            client,
            connection: Mutex::new(connection),
        })
        .invoke_handler(tauri::generate_handler![
            check_service,
            paired_device,
            issue_pairing_code,
            owner_customer::owner_customer,
            pair_device,
            disconnect,
            heartbeat,
            team_roster,
            owner_team::owner_team,
            list_requests,
            get_request,
            list_sessions,
            sync_local_sessions,
            send_request,
            answer_request
        ])
        .run(tauri::generate_context!())
        .expect("failed to start Agents-PC Team");
}
