//! Highlight marks in the Spiral/Slicer specification text.
//!
//! The webview sends marked text as structured runs (`[{"text": .., "mark": "highlight"}]`),
//! never HTML. Every run is checked here before Typst sees it: only known marks, no unknown keys,
//! bounded size. Plain strings (older payloads) stay valid.

use serde::Deserialize;
use serde_json::Value;

use crate::error::{HostError, HostResult};

const MAX_RUNS: usize = 2000;
const MAX_CHARS: usize = 20_000;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Mark {
    Highlight,
    Bold,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Run {
    text: String,
    mark: Option<Mark>,
}

fn check_text(value: Option<&Value>, what: &str) -> HostResult<()> {
    let bad = |why: &str| HostError::invalid_argument(format!("spiral {what}: {why}"));
    match value {
        None | Some(Value::Null) | Some(Value::String(_)) => Ok(()),
        Some(Value::Array(items)) => {
            if items.len() > MAX_RUNS {
                return Err(bad("too many runs"));
            }
            let mut chars = 0;
            for item in items {
                let run: Run = serde_json::from_value(item.clone())
                    .map_err(|error| bad(&format!("invalid run: {error}")))?;
                let _ = run.mark;
                chars += run.text.chars().count();
            }
            if chars > MAX_CHARS {
                return Err(bad("text too long"));
            }
            Ok(())
        }
        Some(_) => Err(bad("must be text or runs")),
    }
}

/// Validates every marked field of `spiral` (absent or null: nothing to check).
pub fn validate(spiral: Option<&Value>) -> HostResult<()> {
    let Some(spiral) = spiral.filter(|v| !v.is_null()) else {
        return Ok(());
    };
    for key in ["machine", "kindAttn"] {
        if let Some(field) = spiral.get(key).filter(|v| !v.is_null()) {
            check_text(field.get("value"), key)?;
        }
    }
    if let Some(note) = spiral.get("note").filter(|v| !v.is_null()) {
        check_text(note.get("text"), "note")?;
    }
    if let Some(rows) = spiral.get("rows").and_then(Value::as_array) {
        for row in rows {
            check_text(row.get("description"), "row description")?;
            check_text(row.get("type"), "row type")?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn accepts_plain_and_known_marks() {
        let spiral = json!({
            "machine": { "label": "Machine:", "value": [
                { "text": "Sample ", "mark": null },
                { "text": "000", "mark": "highlight" },
                { "text": " unit", "mark": "bold" }
            ]},
            "kindAttn": { "label": "Kind Attn.:", "value": "Sample Person" },
            "rows": [{ "no": "1.", "description": [{ "text": "x", "mark": null }], "type": "y" }],
            "note": null
        });
        assert!(validate(Some(&spiral)).is_ok());
        assert!(validate(None).is_ok());
    }

    #[test]
    fn refuses_unknown_marks_keys_and_shapes() {
        let bad = [
            json!({ "note": { "label": "N", "text": [{ "text": "x", "mark": "script" }] } }),
            json!({ "note": { "label": "N", "text": [{ "text": "x", "html": "<b>" }] } }),
            json!({ "rows": [{ "description": 5, "type": "y" }] }),
            json!({ "machine": { "label": "M", "value": [{ "mark": "bold" }] } }),
        ];
        for spiral in bad {
            assert!(validate(Some(&spiral)).is_err(), "{spiral}");
        }
    }
}
