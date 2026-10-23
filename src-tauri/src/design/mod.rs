//! Document Designer: the design schema, its validation, and the plan the PDF template lays out.
//! See docs/document-designer.md.

pub mod assets;
pub mod model;
pub mod plan;
pub mod richtext;
pub mod store;
pub mod validate;

#[cfg(test)]
mod tests;

use serde::Serialize;

pub use model::{Base, Design};
pub use validate::{DocType, Warning};

/// The Classic design: today's layout, described as elements. Printed by today's template.
pub const CLASSIC_JSON: &str = include_str!("../../design/fixtures/valid/classic.json");

pub fn classic() -> Design {
    serde_json::from_str(CLASSIC_JSON).expect("the Classic design is valid")
}

/// What will actually print, and why.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Accepted {
    pub design: Design,
    /// True when the given design was refused and Classic is used instead.
    pub fallback: bool,
    pub warnings: Vec<Warning>,
}

/// Parses and validates. Never fails: an untrustworthy design becomes Classic, with warnings.
pub fn accept(json: &str, doc: DocType) -> Accepted {
    let parsed = validate::parse(json).map_err(|w| vec![w]);
    match parsed.and_then(|design| validate::validate(design, doc)) {
        Ok((design, mut warnings)) => {
            if doc != DocType::TaxInvoice {
                warnings.extend(validate::contrast_warnings(&design));
            }
            Accepted {
                design,
                fallback: false,
                warnings,
            }
        }
        Err(reasons) => {
            // First: the code the UI keys its "printed as Classic" banner on.
            let mut warnings = vec![Warning {
                code: "design_refused",
                element: None,
                detail: String::new(),
            }];
            warnings.extend(reasons);
            Accepted {
                design: classic(),
                fallback: true,
                warnings,
            }
        }
    }
}
