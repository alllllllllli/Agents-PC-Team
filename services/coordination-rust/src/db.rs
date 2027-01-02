use std::{
    path::Path,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use rusqlite::{Connection, Row, types::Type};
use serde::de::DeserializeOwned;
use serde_json::Value;

use crate::api::ApiError;

pub fn open(path: &Path) -> Result<Connection, ApiError> {
    let connection = Connection::open(path)?;
    connection.busy_timeout(Duration::from_secs(5))?;
    connection.execute_batch(
        "PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;",
    )?;
    Ok(connection)
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

pub(crate) fn stored_enum<T: DeserializeOwned>(row: &Row<'_>, column: &str) -> rusqlite::Result<T> {
    let index = row.as_ref().column_index(column)?;
    serde_json::from_value(
        row.get::<_, Option<String>>(index)?
            .map_or(Value::Null, Value::String),
    )
    .map_err(|error| rusqlite::Error::FromSqlConversionFailure(index, Type::Text, Box::new(error)))
}

pub(crate) fn unsigned(row: &Row<'_>, column: &str) -> rusqlite::Result<Option<u64>> {
    let index = row.as_ref().column_index(column)?;
    row.get::<_, Option<i64>>(index)?
        .map(|value| {
            u64::try_from(value).map_err(|_| rusqlite::Error::IntegralValueOutOfRange(index, value))
        })
        .transpose()
}

pub(crate) fn required_unsigned(row: &Row<'_>, column: &str) -> rusqlite::Result<u64> {
    unsigned(row, column)?.ok_or_else(|| {
        let index = row
            .as_ref()
            .column_index(column)
            .expect("column checked by unsigned");
        rusqlite::Error::InvalidColumnType(index, column.to_owned(), Type::Null)
    })
}
