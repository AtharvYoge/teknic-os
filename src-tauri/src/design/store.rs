//! Saving the working design of one document type and layout. The design is validated here, not
//! trusted from the webview: a refused design is not stored, and out-of-range numbers are stored
//! clamped. New images are checked and stored by their SHA-256 in the same transaction, with an
//! audit row. Only the owner reaches this (see `commands::design`).

use std::collections::BTreeSet;

use base64::Engine;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::assets;
use super::model::Design;
use super::validate::{self, DocType, Warning};
use crate::auth::SignedInUser;
use crate::error::{HostError, HostResult};
use crate::time::UtcTimestamp;

/// At most this many new images in one save.
const MAX_NEW_ASSETS: usize = 32;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewAsset {
    pub sha256: String,
    pub media_type: String,
    pub data_base64: String,
    #[serde(default)]
    pub name: Option<String>,
    /// Set when this image is a cutout of another stored asset.
    #[serde(default)]
    pub source_sha256: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveRequest {
    pub document_type: String,
    pub layout: String,
    pub design_json: String,
    #[serde(default)]
    pub assets: Vec<NewAsset>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveReport {
    /// The design as stored: validated, with out-of-range numbers clamped.
    pub design_json: String,
    pub warnings: Vec<Warning>,
}

fn refused(detail: impl std::fmt::Display) -> HostError {
    HostError::invalid_argument(format!("design.refused: {detail}"))
}

/// Every image hash the design points at (image elements and logo slots).
pub fn referenced_assets(design: &Design) -> BTreeSet<String> {
    design
        .first_page
        .elements
        .iter()
        .chain(&design.continuation.elements)
        .filter_map(|e| e.props.get("asset").and_then(|a| a.as_str()))
        .map(str::to_owned)
        .collect()
}

fn store_asset(connection: &Connection, asset: &NewAsset, now: &str) -> HostResult<()> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&asset.data_base64)
        .map_err(|_| assets::Problem::Content.error("not base64"))?;
    assets::check(&asset.media_type, &bytes).map_err(|p| p.error(bytes.len()))?;
    if assets::sha256_hex(&bytes) != asset.sha256 {
        return Err(assets::Problem::Content.error("hash mismatch"));
    }
    let name: Option<String> = asset.name.as_deref().map(|n| n.chars().take(120).collect());
    let source = asset.source_sha256.as_deref().filter(|s| s.len() == 64);
    let kind = if source.is_some() {
        "processed"
    } else {
        "original"
    };
    connection.execute(
        "INSERT INTO design_assets
            (sha256, media_type, bytes, kind, source_sha256, name, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT (sha256) DO NOTHING",
        params![
            asset.sha256,
            asset.media_type,
            bytes,
            kind,
            source,
            name,
            now
        ],
    )?;
    Ok(())
}

pub fn save(
    connection: &Connection,
    actor: Option<&SignedInUser>,
    request: &SaveRequest,
) -> HostResult<SaveReport> {
    let doc = DocType::parse(&request.document_type)
        .ok_or_else(|| HostError::invalid_argument("design: unknown document type"))?;
    if !matches!(request.layout.as_str(), "STANDARD" | "SPIRAL") {
        return Err(HostError::invalid_argument("design: unknown layout"));
    }
    if request.assets.len() > MAX_NEW_ASSETS {
        return Err(HostError::invalid_argument("design: too many new images"));
    }
    let parsed = validate::parse(&request.design_json).map_err(|w| refused(w.code))?;
    let (design, warnings) = validate::validate(parsed, doc).map_err(|reasons| {
        let codes: Vec<&str> = reasons.iter().map(|w| w.code).collect();
        refused(codes.join(", "))
    })?;
    let stored = serde_json::to_string(&design)
        .map_err(|error| HostError::invalid_argument(error.to_string()))?;
    let now = UtcTimestamp::now().iso();

    let transaction = connection.unchecked_transaction()?;
    for asset in &request.assets {
        store_asset(&transaction, asset, &now)?;
    }
    for hash in referenced_assets(&design) {
        let found: Option<i64> = transaction
            .query_row(
                "SELECT 1 FROM design_assets WHERE sha256 = ?1",
                [&hash],
                |row| row.get(0),
            )
            .optional()?;
        if found.is_none() {
            return Err(refused(format!("asset_missing {hash}")));
        }
    }
    transaction.execute(
        "INSERT INTO document_designs (document_type, layout, design_json, updated_at, updated_by)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (document_type, layout) DO UPDATE SET
           design_json = excluded.design_json,
           updated_at = excluded.updated_at,
           updated_by = excluded.updated_by",
        params![
            request.document_type,
            request.layout,
            stored,
            now,
            actor.map(|user| user.id.as_str())
        ],
    )?;
    let entity = format!("{}/{}", request.document_type, request.layout);
    transaction.execute(
        "INSERT INTO audit_logs
           (id, user_id, actor_name, action, entity_type, entity_id, new_value, summary)
         VALUES (?1, ?2, ?3, 'designer.design_saved', 'document_design', ?4, ?5, ?6)",
        params![
            crate::trash::ulid(),
            actor.map(|user| user.id.as_str()),
            actor.map(|user| user.display_name.as_str()),
            entity,
            serde_json::json!({
                "elements": design.first_page.elements.len()
                    + design.continuation.elements.len(),
                "newAssets": request.assets.iter().map(|a| &a.sha256).collect::<Vec<_>>(),
                "warnings": warnings.iter().map(|w| w.code).collect::<Vec<_>>(),
            })
            .to_string(),
            "Saved the document design",
        ],
    )?;
    transaction.commit()?;
    Ok(SaveReport {
        design_json: stored,
        warnings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::migrations::{apply, pending, MIGRATIONS};
    use crate::database::{open_connection, Database};

    const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13];

    fn migrated() -> (tempfile::TempDir, std::path::PathBuf, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.db");
        let mut connection = open_connection(&path).unwrap();
        for migration in pending(&connection, MIGRATIONS).unwrap() {
            apply(&mut connection, migration, "2030-04-01T00:00:00.000Z").unwrap();
        }
        (dir, path, connection)
    }

    fn with_image(hash: &str) -> String {
        let mut design: serde_json::Value =
            serde_json::from_str(super::super::CLASSIC_JSON).unwrap();
        design["base"] = "free".into();
        design["firstPage"]["elements"]
            .as_array_mut()
            .unwrap()
            .push(serde_json::json!({
                "id": "img", "type": "image", "name": "Image", "xMm": 20, "yMm": 230,
                "wMm": 400, "hMm": 20, "anchor": "top", "rotationDeg": 15,
                "props": { "asset": hash, "fit": "fit" }
            }));
        design.to_string()
    }

    fn request(json: String, assets: Vec<NewAsset>) -> SaveRequest {
        SaveRequest {
            document_type: "QUOTATION".into(),
            layout: "STANDARD".into(),
            design_json: json,
            assets,
        }
    }

    fn png_asset() -> NewAsset {
        NewAsset {
            sha256: assets::sha256_hex(PNG),
            media_type: "image/png".into(),
            data_base64: base64::engine::general_purpose::STANDARD.encode(PNG),
            name: Some("logo.png".into()),
            source_sha256: None,
        }
    }

    fn count(connection: &Connection, sql: &str) -> i64 {
        connection.query_row(sql, [], |row| row.get(0)).unwrap()
    }

    #[test]
    fn stores_a_clamped_design_with_its_new_image_and_an_audit_row() {
        let (_dir, _path, connection) = migrated();
        let hash = assets::sha256_hex(PNG);
        let report = save(
            &connection,
            None,
            &request(with_image(&hash), vec![png_asset()]),
        )
        .unwrap();
        assert!(report.warnings.iter().any(|w| w.code == "bounds_clamped"));
        let stored: String = connection
            .query_row(
                "SELECT design_json FROM document_designs
                 WHERE document_type = 'QUOTATION' AND layout = 'STANDARD'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(stored, report.design_json);
        let design: Design = serde_json::from_str(&stored).unwrap();
        let image = design.first_page.elements.last().unwrap();
        assert!(image.x_mm + image.w_mm <= 210.0 + 1e-9);
        assert_eq!(image.rotation_deg, 15.0);
        assert_eq!(count(&connection, "SELECT count(*) FROM design_assets"), 1);
        let audits = "SELECT count(*) FROM audit_logs WHERE action = 'designer.design_saved'";
        assert_eq!(count(&connection, audits), 1);

        // Saving again with the same image stores it once.
        save(
            &connection,
            None,
            &request(with_image(&hash), vec![png_asset()]),
        )
        .unwrap();
        assert_eq!(count(&connection, "SELECT count(*) FROM design_assets"), 1);
        assert_eq!(
            count(&connection, "SELECT count(*) FROM document_designs"),
            1
        );
    }

    #[test]
    fn refuses_invalid_designs_missing_images_and_bad_bytes_and_writes_nothing() {
        let (_dir, _path, connection) = migrated();
        let hash = assets::sha256_hex(PNG);
        let error = save(&connection, None, &request(with_image(&hash), vec![])).unwrap_err();
        assert!(error.to_string().contains("asset_missing"), "{error}");

        let error = save(
            &connection,
            None,
            &request("{\"version\":1}".into(), vec![]),
        )
        .unwrap_err();
        assert!(
            error.to_string().contains("design.refused: malformed"),
            "{error}"
        );

        let mut bad = png_asset();
        bad.sha256 = "0".repeat(64);
        let error = save(&connection, None, &request(with_image(&hash), vec![bad])).unwrap_err();
        assert!(
            error.to_string().contains("design.image_content"),
            "{error}"
        );

        let mut wrong_type = png_asset();
        wrong_type.media_type = "image/jpeg".into();
        let error = save(
            &connection,
            None,
            &request(with_image(&hash), vec![wrong_type]),
        )
        .unwrap_err();
        assert!(
            error.to_string().contains("design.image_content"),
            "{error}"
        );

        let mut tax = request(with_image(&hash), vec![png_asset()]);
        tax.document_type = "TAX_INVOICE".into();
        let mut design: serde_json::Value = serde_json::from_str(&tax.design_json).unwrap();
        design["firstPage"]["elements"]
            .as_array_mut()
            .unwrap()
            .retain(|e| e["type"] != "hsnSummary");
        tax.design_json = design.to_string();
        let error = save(&connection, None, &tax).unwrap_err();
        assert!(error.to_string().contains("required_missing"), "{error}");

        assert_eq!(
            count(&connection, "SELECT count(*) FROM document_designs"),
            0
        );
        assert_eq!(count(&connection, "SELECT count(*) FROM design_assets"), 0);
        assert_eq!(count(&connection, "SELECT count(*) FROM audit_logs"), 0);
    }

    #[test]
    fn only_the_owner_may_save() {
        let (_dir, path, connection) = migrated();
        connection
            .execute_batch(
                "INSERT INTO users (id, display_name, username, role, password_hash) VALUES
                   ('01ARZ3NDEKTSV4RRFFQ69G5U01', 'Staff', 'staff', 'STAFF', 'x');",
            )
            .unwrap();
        let database = Database::open(&path).unwrap();
        database
            .sign_in(SignedInUser {
                id: "01ARZ3NDEKTSV4RRFFQ69G5U01".into(),
                display_name: "Staff".into(),
                username: "staff".into(),
                role: "STAFF".into(),
                active: true,
            })
            .unwrap();
        let json = super::super::CLASSIC_JSON.to_string();
        let refused = database.write_as_owner(|c, actor| save(c, actor, &request(json, vec![])));
        assert!(refused.unwrap_err().to_string().contains("auth.forbidden"));
        assert_eq!(
            count(&connection, "SELECT count(*) FROM document_designs"),
            0
        );
    }
}
