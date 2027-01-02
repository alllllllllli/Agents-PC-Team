mod api;
mod db;
mod devices;
mod migration;
mod network;
mod sessions;
mod workflow;

use std::{
    collections::HashMap,
    env,
    fs::{self, File, OpenOptions},
    net::{IpAddr, Ipv4Addr, SocketAddr},
    path::PathBuf,
    sync::Arc,
    time::Duration,
};

use axum::{
    Router,
    body::to_bytes,
    extract::{ConnectInfo, Request, State},
    http::{Method, StatusCode},
    response::Response,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::{
    api::{ApiError, require_token, success},
    devices::{Devices, Identity},
    network::LocalNetwork,
    sessions::Sessions,
    workflow::Workflow,
};

struct Service {
    devices: Devices,
    workflow: Workflow,
    sessions: Sessions,
    lan: LocalNetwork,
    owner: [u8; 32],
    read: [u8; 32],
    address: SocketAddr,
    _lock: File,
}

enum RouteAuth {
    Public,
    Owner,
    Read,
    Device,
    LocalNetwork,
}

fn route_auth(method: &Method, path: &str) -> Option<RouteAuth> {
    use RouteAuth::*;
    Some(match (method.as_str(), path) {
        ("GET", "/health") | ("POST", "/devices/pair") => Public,
        ("GET", "/task/list" | "/task/get" | "/task/evidence") => Read,
        ("GET", "/network/local") => LocalNetwork,
        (
            "GET",
            "/team/roster"
            | "/session-index/changes"
            | "/worker/tasks"
            | "/customer/requests"
            | "/customer/requests/detail",
        )
        | (
            "POST",
            "/devices/heartbeat"
            | "/session-index/sync"
            | "/worker/tasks/claim"
            | "/worker/tasks/heartbeat"
            | "/worker/tasks/submit"
            | "/worker/tasks/inbox"
            | "/worker/tasks/message"
            | "/worker/tasks/memory"
            | "/worker/subagents/list"
            | "/worker/subagents/create"
            | "/worker/subagents/review"
            | "/worker/subagents/cancel"
            | "/customer/requests"
            | "/customer/requests/answer",
        ) => Device,
        (
            "GET",
            "/team/agents"
            | "/team/tasks/detail"
            | "/team/requests"
            | "/team/requests/detail"
            | "/team/requests/queue",
        )
        | (
            "POST",
            "/devices/pair-code"
            | "/devices/revoke"
            | "/team/agents/upsert"
            | "/team/tasks/assign"
            | "/team/tasks/review"
            | "/team/tasks/reassign"
            | "/team/requests/assign"
            | "/team/requests/relay"
            | "/team/requests/clarify"
            | "/team/requests/link"
            | "/team/requests/plan"
            | "/team/requests/plan/cancel",
        ) => Owner,
        _ => return None,
    })
}

fn env_value(name: &str) -> Option<String> {
    env::var(name).ok().filter(|value| !value.is_empty())
}

fn digest_from_env(name: &str) -> Result<Option<[u8; 32]>, String> {
    env_value(name)
        .map(|value| {
            if value.len() < 32 || !value.bytes().all(|ch| (b'!'..=b'~').contains(&ch)) {
                return Err(format!(
                    "{name} must contain at least 32 printable ASCII characters without spaces"
                ));
            }
            Ok(Sha256::digest(value.as_bytes()).into())
        })
        .transpose()
}

async fn run() -> Result<(), Box<dyn std::error::Error>> {
    let owner = digest_from_env("AGENTS_PC_TEAM_BOARD_TOKEN")?
        .ok_or("Set AGENTS_PC_TEAM_BOARD_TOKEN before starting coordination")?;
    let read = digest_from_env("AGENTS_PC_TEAM_READ_TOKEN")?.unwrap_or(owner);
    let configured_host =
        env_value("AGENTS_PC_TEAM_HOST").unwrap_or_else(|| "127.0.0.1".to_owned());
    let host = if configured_host.eq_ignore_ascii_case("localhost") {
        IpAddr::V4(Ipv4Addr::LOCALHOST)
    } else {
        configured_host.parse()?
    };
    if !host.is_loopback() {
        return Err(
            "The Rust preview listens on loopback. Use a TLS reverse proxy for remote devices"
                .into(),
        );
    }
    for unsupported in [
        "AGENTS_PC_TEAM_TLS_CERT_FILE",
        "AGENTS_PC_TEAM_TLS_KEY_FILE",
        "AGENTS_PC_TEAM_DEVICE_CREDENTIALS",
    ] {
        if env_value(unsupported).is_some() {
            return Err(format!("{unsupported} is unsupported by the Rust preview").into());
        }
    }
    let lan = LocalNetwork::from_config(
        env_value("AGENTS_PC_TEAM_LAN_ADDRESSES").as_deref(),
        env_value("AGENTS_PC_TEAM_LAN_PORT").as_deref(),
    )?;
    let port = env_value("AGENTS_PC_TEAM_PORT")
        .map(|port| port.parse())
        .transpose()?
        .unwrap_or(13090);
    let data = PathBuf::from(
        env_value("AGENTS_PC_TEAM_DATA_DIR")
            .ok_or("Set AGENTS_PC_TEAM_DATA_DIR to a dedicated Rust preview directory")?,
    )
    .join("coordination");
    if data.join("team.db").try_exists()? {
        return Err(
            "Node coordination data detected. Use a dedicated Rust preview directory".into(),
        );
    }
    fs::create_dir_all(&data)?;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(data.join("rust-preview.lock"))?;
    fs2::FileExt::try_lock_exclusive(&lock)
        .map_err(|_| "Cannot lock coordination data. Another preview process may be using it")?;
    let account =
        env_value("AGENTS_PC_TEAM_OWNER_ACCOUNT_ID").unwrap_or_else(|| "owner".to_owned());
    let listener = tokio::net::TcpListener::bind((host, port)).await?;
    let state = Arc::new(Service {
        devices: Devices::open(&data.join("team.db.team.sqlite"), account.trim())?,
        workflow: Workflow::open(&data.join("rust-workflow.sqlite"))?,
        sessions: Sessions::open(&data.join("team.db.session-index.sqlite"))?,
        lan,
        owner,
        read,
        address: listener.local_addr()?,
        _lock: lock,
    });
    println!(
        "[Agents-PC Team] coordination service listening at http://{}",
        state.address
    );
    let app = Router::new().fallback(handle).with_state(state);
    #[cfg(unix)]
    let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async move {
        #[cfg(unix)]
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {},
            _ = terminate.recv() => {},
        }
        #[cfg(not(unix))]
        let _ = tokio::signal::ctrl_c().await;
    })
    .await?;
    Ok(())
}

async fn handle(
    State(state): State<Arc<Service>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    request: Request,
) -> Result<Response, ApiError> {
    let (parts, stream) = request.into_parts();
    let path = parts.uri.path().trim_end_matches('/');
    let path = if path.is_empty() { "/" } else { path }.to_owned();
    let auth = route_auth(&parts.method, &path).ok_or_else(|| {
        ApiError::new(
            StatusCode::NOT_FOUND,
            "NO_ROUTE",
            format!("No route for {} {path}", parts.method),
        )
    })?;
    if parts.method == Method::POST && path == "/devices/pair" {
        state.devices.check_pairing_attempt(peer.ip())?;
    }
    let (state, identity, parts, path) = tokio::task::spawn_blocking(move || {
        let identity = match auth {
            RouteAuth::Device => Some(state.devices.authenticate(&parts.headers)?),
            RouteAuth::LocalNetwork if parts.headers.contains_key("x-team-device-token") => {
                Some(state.devices.authenticate(&parts.headers)?)
            }
            RouteAuth::Owner | RouteAuth::LocalNetwork => {
                require_token(&parts.headers, &state.owner, None)?;
                None
            }
            RouteAuth::Read => {
                require_token(&parts.headers, &state.owner, Some(&state.read))?;
                None
            }
            RouteAuth::Public => None,
        };
        Ok::<_, ApiError>((state, identity, parts, path))
    })
    .await
    .map_err(|error| ApiError::internal(error.to_string()))??;
    let query: HashMap<String, String> =
        serde_urlencoded::from_str(parts.uri.query().unwrap_or_default())
            .map_err(|_| ApiError::invalid("Invalid URL query"))?;
    let mut body = json!({});
    if parts.method == Method::POST {
        let limit = if path.starts_with("/devices/") || path == "/team/agents/upsert" {
            8192
        } else {
            1_048_576
        };
        let bytes = tokio::time::timeout(Duration::from_secs(15), to_bytes(stream, limit))
            .await
            .map_err(|_| {
                ApiError::new(
                    StatusCode::REQUEST_TIMEOUT,
                    "REQUEST_TIMEOUT",
                    "Request body timed out",
                )
            })?
            .map_err(|_| {
                ApiError::invalid("Request body could not be read or exceeds the size limit")
            })?;
        if !bytes.is_empty() {
            body = serde_json::from_slice(&bytes).map_err(|_| {
                ApiError::new(
                    StatusCode::BAD_REQUEST,
                    "INVALID_JSON",
                    "Expected JSON request body",
                )
            })?;
            if !body.is_object() {
                return Err(ApiError::invalid("Request body must be an object"));
            }
        }
    }
    let output = tokio::task::spawn_blocking(move || {
        dispatch(
            &state,
            &parts.method,
            &path,
            identity.as_ref(),
            &query,
            body,
        )
    })
    .await
    .map_err(|error| ApiError::internal(error.to_string()))??;
    success(output)
}

fn dispatch(
    service: &Service,
    method: &Method,
    path: &str,
    identity: Option<&Identity>,
    query: &HashMap<String, String>,
    body: Value,
) -> Result<Value, ApiError> {
    let device = || identity.ok_or_else(|| ApiError::internal("Missing device route identity"));
    match path {
        "/health" => Ok(json!({
                "service": "Agents-PC Team coordination", "implementation": "rust-preview",
                "version": env!("CARGO_PKG_VERSION"), "lan_instance": service.lan.instance(),
                "listen_host": service.address.ip().to_string(), "listen_port": service.address.port(),
        })),
        "/devices/pair" => service.devices.pair(body),
        "/devices/pair-code" => service.devices.issue_pairing_code(body),
        "/devices/revoke" => service.devices.revoke(body),
        "/team/agents/upsert" => service.devices.upsert_agent(body),
        "/team/roster" => Ok(json!(
            service.workflow.roster(service.devices.roster()?, true)?
        )),
        "/team/agents" => Ok(json!(
            service.workflow.roster(service.devices.roster()?, false)?
        )),
        "/devices/heartbeat" => service.devices.heartbeat(device()?, body),
        "/session-index/sync" => service.sessions.sync(device()?, body),
        "/session-index/changes" => service.sessions.changes(device()?, query),
        "/network/local" => Ok(service.lan.discovery()),
        _ => service.workflow.handle(
            &service.devices,
            identity,
            method.as_str(),
            path,
            query,
            body,
        ),
    }
}

#[tokio::main(worker_threads = 2)]
async fn main() {
    const USAGE: &str = "Usage: agents-pc-team-coordination [migrate-node <stopped-node-backup> <new-rust-data-directory>]";
    let args = env::args_os().skip(1).collect::<Vec<_>>();
    let result = match args.as_slice() {
        [] => run().await,
        [mode, source, destination] if mode == "migrate-node" => {
            migration::migrate(source.as_ref(), destination.as_ref())
        }
        [help] if help == "--help" || help == "-h" => {
            println!("{USAGE}");
            Ok(())
        }
        _ => Err(USAGE.into()),
    };
    if let Err(error) = result {
        eprintln!("[Agents-PC Team] coordination failed: {error}");
        std::process::exit(1);
    }
}
