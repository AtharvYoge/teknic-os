//! Statement rules for the webview connection. DDL is already refused by the authorizer.
//! These rules refuse business changes the signed-in role is not allowed to make.

use crate::error::{HostError, HostResult};

use super::AccessMode;

const BUSINESS_TABLES: &[&str] = &[
    "users",
    "companies",
    "company_addresses",
    "company_contacts",
    "company_bank_accounts",
    "company_document_defaults",
    "customers",
    "customer_addresses",
    "customer_contacts",
    "customer_aliases",
    "products",
    "product_aliases",
    "product_prices",
    "documents",
    "document_number_series",
    "document_sequences",
    "document_versions",
    "document_lines",
    "document_advances",
    "document_relations",
    "audit_logs",
    "historical_documents",
    "historical_document_fields",
    "historical_document_links",
    "historical_document_text",
    "historical_document_bodies",
    "historical_price_observations",
    "historical_extraction_runs",
    "historical_search_grams",
    "historical_path_heads",
    "historical_sightings",
    "historical_import_jobs",
    "historical_import_items",
    "customer_trash",
    "document_trash",
    "trash_purged",
    "document_gst_filings",
    "document_designs",
    "design_templates",
    "design_assets",
    "brand_kit",
    "inventory_categories",
    "inventory_units",
    "inventory_locations",
    "suppliers",
    "inventory_items",
    "item_suppliers",
    "inventory_balances",
    "inventory_counters",
    "bom_revisions",
    "bom_lines",
    "manufacturing_orders",
    "mo_requirements",
    "stock_movements",
    "reservation_entries",
    "mo_completions",
    "finished_serials",
    "purchase_requirements",
    "purchase_requirement_lines",
    "purchase_orders",
    "purchase_order_lines",
    "goods_receipts",
    "goods_receipt_lines",
    "supplier_returns",
    "dispatches",
    "inventory_operations",
    "alert_acknowledgements",
];

const OWNER_ONLY_TABLES: &[&str] = &[
    "users",
    "companies",
    "company_addresses",
    "company_contacts",
    "company_bank_accounts",
    "company_document_defaults",
    "customers",
    "customer_addresses",
    "customer_contacts",
    "customer_aliases",
    "products",
    "product_aliases",
    "product_prices",
    "document_number_series",
    "document_sequences",
    "customer_trash",
    "document_trash",
    "trash_purged",
    "document_gst_filings",
    "document_designs",
    "design_templates",
    "design_assets",
    "brand_kit",
    "inventory_categories",
    "inventory_units",
    "inventory_locations",
    "suppliers",
    "inventory_items",
    "item_suppliers",
    "mo_requirements",
    "mo_completions",
    "finished_serials",
    "supplier_returns",
    "dispatches",
];

const DOCUMENT_OWNER_COLUMNS: &[&str] = &[
    "status",
    "fiscal_year",
    "sequence_number",
    "display_number",
    "cancellation_reason",
    "cancelled_at",
];

fn forbidden(detail: &str) -> HostError {
    HostError::invalid_argument(format!("auth.forbidden: {detail}"))
}

fn mentions(sql: &str, table: &str) -> bool {
    let sql = sql.as_bytes();
    let table = table.as_bytes();
    let mut start = 0;
    while start + table.len() <= sql.len() {
        if sql[start..].starts_with(table) {
            let before_ok = start == 0 || !is_ident(sql[start - 1]);
            let after = start + table.len();
            let after_ok = after == sql.len() || !is_ident(sql[after]);
            if before_ok && after_ok {
                return true;
            }
        }
        start += 1;
    }
    false
}

fn is_ident(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

fn set_clause(sql: &str) -> Option<String> {
    let lower = sql.to_ascii_lowercase();
    let set = lower.find(" set ")?;
    let after = &lower[set + 5..];
    let end = after.find(" where ").unwrap_or(after.len());
    Some(after[..end].to_string())
}

/// BEGIN/COMMIT/ROLLBACK/SAVEPOINT/RELEASE. They change no rows on their own, and the frontend
/// wraps every write (including the language preference on the sign-in screen) in one.
fn is_transaction_control(lower: &str) -> bool {
    let first = lower
        .trim_start()
        .split(|c: char| !c.is_ascii_alphabetic())
        .next()
        .unwrap_or("");
    matches!(
        first,
        "begin" | "commit" | "end" | "rollback" | "savepoint" | "release"
    )
}

/// Settings only the owner may change. The key is a bound parameter, so it is checked here.
const OWNER_SETTING_PREFIXES: &[&str] = &["ai."];

/// Refuses a write of an owner-only setting by anyone but the owner.
pub fn decide_params(mode: &AccessMode, sql: &str, params: &[serde_json::Value]) -> HostResult<()> {
    let owner = match mode {
        AccessMode::Unrestricted => return Ok(()),
        AccessMode::SignedIn(user) => user.role == "OWNER",
        AccessMode::Locked => false,
    };
    if owner {
        return Ok(());
    }
    let lower = sql.to_ascii_lowercase();
    if mentions(&lower, "app_settings") {
        let protected = params.iter().any(|param| {
            param.as_str().is_some_and(|text| {
                OWNER_SETTING_PREFIXES
                    .iter()
                    .any(|prefix| text.starts_with(prefix))
            })
        });
        if protected
            || OWNER_SETTING_PREFIXES
                .iter()
                .any(|prefix| lower.contains(&format!("'{prefix}")))
        {
            return Err(forbidden("this setting is limited to the owner"));
        }
    }
    if staff_inventory_forbidden(&lower, params) {
        return Err(forbidden("this inventory action is limited to the owner"));
    }
    Ok(())
}

/// Status and movement values staff may not post. The service binds them as parameters.
fn staff_inventory_forbidden(lower: &str, params: &[serde_json::Value]) -> bool {
    let hit = |needle: &str| {
        let token = needle.to_ascii_lowercase();
        params.iter().any(|param| {
            param
                .as_str()
                .is_some_and(|text| text.eq_ignore_ascii_case(needle))
        }) || lower.contains(&format!("'{token}'"))
    };
    if mentions(lower, "stock_movements") {
        for kind in [
            "OPENING_BALANCE",
            "ADJUSTMENT_IN",
            "ADJUSTMENT_OUT",
            "REVERSAL",
            "SALES_DISPATCH",
        ] {
            if hit(kind) {
                return true;
            }
        }
    }
    if mentions(lower, "manufacturing_orders") {
        for status in ["RELEASED", "COMPLETED", "CANCELLED"] {
            if hit(status) {
                return true;
            }
        }
    }
    if mentions(lower, "purchase_orders") {
        for status in ["ISSUED", "CANCELLED"] {
            if hit(status) {
                return true;
            }
        }
    }
    if mentions(lower, "bom_revisions") {
        for status in ["ACTIVE", "SUPERSEDED", "ARCHIVED"] {
            if hit(status) {
                return true;
            }
        }
    }
    false
}

/// `writing` is false for a select. Unrestricted connections are not gated.
pub fn decide(mode: &AccessMode, sql: &str, writing: bool) -> HostResult<()> {
    if matches!(mode, AccessMode::Unrestricted) {
        return Ok(());
    }
    let compact = sql.split_whitespace().collect::<Vec<_>>().join(" ");
    let lower = compact.to_ascii_lowercase();
    if lower.contains("password_hash")
        || lower.contains("recovery_hash")
        || lower.contains("session_hash")
    {
        return Err(forbidden("the password hash is not readable"));
    }
    match mode {
        AccessMode::Unrestricted => Ok(()),
        AccessMode::Locked => {
            if BUSINESS_TABLES.iter().any(|table| mentions(&lower, table)) {
                return Err(forbidden("sign in before using company data"));
            }
            if writing && is_transaction_control(&lower) {
                return Ok(());
            }
            if writing && !mentions(&lower, "app_settings") {
                return Err(forbidden("sign in before changing company data"));
            }
            Ok(())
        }
        AccessMode::SignedIn(user) if user.role == "OWNER" => {
            if writing && mentions(&lower, "users") {
                return Err(forbidden("users are changed through the sign-in service"));
            }
            Ok(())
        }
        AccessMode::SignedIn(_) => {
            if !writing {
                return Ok(());
            }
            if OWNER_ONLY_TABLES
                .iter()
                .any(|table| mentions(&lower, table))
            {
                return Err(forbidden("this action is limited to the owner"));
            }
            if mentions(&lower, "documents") {
                if let Some(assignments) = set_clause(&lower) {
                    if DOCUMENT_OWNER_COLUMNS
                        .iter()
                        .any(|column| mentions(&assignments, column))
                    {
                        return Err(forbidden("this action is limited to the owner"));
                    }
                }
            }
            Ok(())
        }
    }
}
