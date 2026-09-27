//! Conversion between JSON values (IPC) and SQLite values.
//! Mirrors `SqlValue` in src/core/database/types.ts: string | number | null.

use rusqlite::types::{Value as SqlValue, ValueRef};
use serde_json::{Number, Value as JsonValue};

use crate::error::{HostError, HostResult};

pub fn json_to_sql(value: &JsonValue) -> HostResult<SqlValue> {
    match value {
        JsonValue::Null => Ok(SqlValue::Null),
        JsonValue::String(text) => Ok(SqlValue::Text(text.clone())),
        JsonValue::Number(number) => {
            if let Some(integer) = number.as_i64() {
                Ok(SqlValue::Integer(integer))
            } else if let Some(real) = number.as_f64() {
                Ok(SqlValue::Real(real))
            } else {
                Err(HostError::invalid_argument(format!("number out of range: {number}")))
            }
        }
        JsonValue::Bool(_) | JsonValue::Array(_) | JsonValue::Object(_) => Err(HostError::invalid_argument(
            "SQL parameters must be string, number or null (store booleans as 0/1, JSON as text)",
        )),
    }
}

pub fn sql_to_json(value: ValueRef<'_>) -> HostResult<JsonValue> {
    match value {
        ValueRef::Null => Ok(JsonValue::Null),
        ValueRef::Integer(integer) => Ok(JsonValue::Number(integer.into())),
        ValueRef::Real(real) => {
            Ok(Number::from_f64(real).map_or(JsonValue::Null, JsonValue::Number))
        }
        ValueRef::Text(bytes) => String::from_utf8(bytes.to_vec())
            .map(JsonValue::String)
            .map_err(|_| HostError::invalid_argument("text column is not valid UTF-8")),
        ValueRef::Blob(_) => Err(HostError::invalid_argument(
            "BLOB columns cannot be returned over IPC",
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn converts_supported_parameters() {
        assert_eq!(json_to_sql(&json!(null)).unwrap(), SqlValue::Null);
        assert_eq!(
            json_to_sql(&json!("SYN-0001")).unwrap(),
            SqlValue::Text("SYN-0001".into())
        );
        assert_eq!(
            json_to_sql(&json!(100300000)).unwrap(),
            SqlValue::Integer(100_300_000)
        );
        assert_eq!(json_to_sql(&json!(-5)).unwrap(), SqlValue::Integer(-5));
        assert_eq!(json_to_sql(&json!(1.5)).unwrap(), SqlValue::Real(1.5));
    }

    #[test]
    fn rejects_unsupported_parameters() {
        for value in [json!(true), json!([1]), json!({ "a": 1 })] {
            assert!(matches!(
                json_to_sql(&value),
                Err(HostError::InvalidArgument { .. })
            ));
        }
    }

    #[test]
    fn converts_column_values() {
        assert_eq!(sql_to_json(ValueRef::Null).unwrap(), json!(null));
        assert_eq!(
            sql_to_json(ValueRef::Integer(15_300_000)).unwrap(),
            json!(15300000)
        );
        assert_eq!(sql_to_json(ValueRef::Real(0.25)).unwrap(), json!(0.25));
        assert_eq!(
            sql_to_json(ValueRef::Text("मराठी".as_bytes())).unwrap(),
            json!("मराठी")
        );
        assert!(sql_to_json(ValueRef::Blob(&[1, 2])).is_err());
    }
}
