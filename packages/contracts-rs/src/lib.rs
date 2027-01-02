//! Shared JSON models for the Agents-PC Team coordination API.
//!
//! Field names, integer flags and nullable fields follow the deployed HTTP
//! responses. These models can also produce JSON Schema with the schema feature.

mod team;
mod workflow;

pub use team::*;
pub use workflow::*;

pub type Milliseconds = i64;
