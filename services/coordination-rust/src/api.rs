use axum::Json;
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::time::Duration;
use subtle::ConstantTimeEq;

pub type Result<T, E = ApiError> = std::result::Result<T, E>;

#[derive(Debug)]
pub struct ApiError {
    status: StatusCode,
    code: &'static str,
    message: String,
    rate_limit: Option<RateLimit>,
}

#[derive(Debug)]
struct RateLimit {
    limit: u8,
    window: Duration,
    remaining: Duration,
}

impl ApiError {
    pub fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status,
            code,
            message: message.into(),
            rate_limit: None,
        }
    }

    pub fn status(&self) -> StatusCode {
        self.status
    }

    pub fn rate_limited(limit: u8, window: Duration, remaining: Duration) -> Self {
        let mut error = Self::new(
            StatusCode::TOO_MANY_REQUESTS,
            "RATE_LIMITED",
            "Too many pairing attempts. Try again after the rate limit expires",
        );
        error.rate_limit = Some(RateLimit {
            limit,
            window,
            remaining,
        });
        error
    }

    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, "INVALID_INPUT", message)
    }

    pub fn unauthorized(message: impl Into<String>) -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "UNAUTHORIZED", message)
    }

    pub fn conflict(message: impl Into<String>) -> Self {
        Self::new(StatusCode::CONFLICT, "CONFLICT", message)
    }

    pub fn revision_conflict(message: impl Into<String>) -> Self {
        Self::new(StatusCode::CONFLICT, "REVISION_CONFLICT", message)
    }

    pub fn internal(message: impl Into<String>) -> Self {
        eprintln!("[coordination] {}", message.into());
        Self::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "INTERNAL",
            "Coordination operation failed",
        )
    }
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, output: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(output, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for ApiError {}

impl From<rusqlite::Error> for ApiError {
    fn from(error: rusqlite::Error) -> Self {
        Self::internal(error.to_string())
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut headers = HeaderMap::new();
        headers.insert(
            header::CACHE_CONTROL,
            "no-store".parse().expect("static header"),
        );
        let retryable = matches!(self.code, "REVISION_CONFLICT" | "CONFLICT")
            || self.status.is_server_error()
            || self.rate_limit.is_some();
        let detail = self.rate_limit.map(|rate| {
            let retry_after_ms = rate.remaining.as_millis().max(1);
            let seconds = retry_after_ms.div_ceil(1000).to_string();
            headers.insert(
                header::RETRY_AFTER,
                seconds.parse().expect("numeric header"),
            );
            json!({
                "limit": rate.limit,
                "window_ms": rate.window.as_millis(),
                "retry_after_ms": retry_after_ms,
            })
        });
        (self.status, headers, Json(json!({
            "ok": false,
            "error": {"code": self.code, "message": self.message, "detail": detail, "retryable": retryable},
        }))).into_response()
    }
}

pub fn success(mut fields: Value) -> Result<Response, ApiError> {
    let object = fields
        .as_object_mut()
        .ok_or_else(|| ApiError::internal("Non-object API response"))?;
    object.insert("ok".into(), Value::Bool(true));
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(fields)).into_response())
}

pub fn require_token(
    headers: &HeaderMap,
    digest: &[u8; 32],
    read_digest: Option<&[u8; 32]>,
) -> Result<(), ApiError> {
    let token = headers
        .get("x-team-token")
        .ok_or_else(|| ApiError::unauthorized("Missing owner key"))?;
    let provided: [u8; 32] = Sha256::digest(token.as_bytes()).into();
    if bool::from(provided.ct_eq(digest))
        || read_digest.is_some_and(|read| bool::from(provided.ct_eq(read)))
    {
        Ok(())
    } else {
        Err(ApiError::unauthorized("The coordination key did not match"))
    }
}
