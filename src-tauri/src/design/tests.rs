use std::collections::HashMap;
use std::path::PathBuf;

use super::model::*;
use super::richtext;
use super::validate::{self, DocType};
use super::*;

const ALL: [DocType; 3] = [
    DocType::Quotation,
    DocType::ProformaInvoice,
    DocType::TaxInvoice,
];

fn fixtures(kind: &str) -> Vec<(String, String)> {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("design/fixtures")
        .join(kind);
    let mut out: Vec<_> = std::fs::read_dir(dir)
        .unwrap()
        .map(|entry| {
            let path = entry.unwrap().path();
            (
                path.file_name().unwrap().to_string_lossy().into_owned(),
                std::fs::read_to_string(&path).unwrap(),
            )
        })
        .collect();
    out.sort();
    out
}

#[test]
fn every_valid_fixture_is_accepted_for_every_document_type() {
    let valid = fixtures("valid");
    assert!(valid.len() >= 2);
    for (name, json) in valid {
        for doc in ALL {
            let accepted = accept(&json, doc);
            assert!(
                !accepted.fallback,
                "{name} {doc:?}: {:?}",
                accepted.warnings
            );
        }
    }
}

#[test]
fn every_invalid_fixture_falls_back_to_classic() {
    for (name, json) in fixtures("invalid") {
        let tax_only = name.starts_with("ti-");
        for doc in ALL {
            let accepted = accept(&json, doc);
            let expect_refused = !tax_only || doc == DocType::TaxInvoice;
            assert_eq!(accepted.fallback, expect_refused, "{name} {doc:?}");
            if expect_refused {
                assert_eq!(accepted.design, classic());
                assert!(!accepted.warnings.is_empty(), "{name}");
            }
        }
    }
}

#[test]
fn the_classic_design_is_classic_and_tax_invoice_complete() {
    let design = classic();
    assert_eq!(design.base, Base::Classic);
    let (_, warnings) = validate::validate(design, DocType::TaxInvoice).unwrap();
    assert!(warnings.is_empty(), "{warnings:?}");
}

fn free() -> Design {
    let mut design = classic();
    design.base = Base::Free;
    design
}

#[test]
fn out_of_page_geometry_is_clamped_with_a_warning() {
    let mut design = free();
    let e = &mut design.first_page.elements[0];
    e.x_mm = 500.0;
    e.y_mm = -20.0;
    e.w_mm = 900.0;
    e.rotation_deg = 45.0; // a data-bound logo slot never rotates
    let (design, warnings) = validate::validate(design, DocType::Quotation).unwrap();
    let e = &design.first_page.elements[0];
    assert_eq!(
        (e.x_mm, e.y_mm, e.w_mm, e.rotation_deg),
        (0.0, 0.0, 210.0, 0.0)
    );
    assert!(warnings.iter().any(|w| w.code == "bounds_clamped"));
    assert!(warnings.iter().any(|w| w.code == "rotation_ignored"));
}

#[test]
fn hostile_json_never_panics_and_falls_back() {
    let deep = "[".repeat(10_000) + &"]".repeat(10_000);
    let huge = format!(
        "{{\"version\":1,\"x\":\"{}\"}}",
        "a".repeat(2 * 1024 * 1024)
    );
    for json in [
        "",
        "null",
        "{}",
        "[]",
        deep.as_str(),
        huge.as_str(),
        r#"{"version":1e999}"#,
        r#"{"version":-1}"#,
        "{\"version\":1,\"base\":\"free\"\u{0}}",
    ] {
        let accepted = accept(json, DocType::TaxInvoice);
        assert!(accepted.fallback);
        assert_eq!(accepted.design, classic());
    }
}

fn text_element(paragraphs: serde_json::Value) -> Element {
    serde_json::from_value(serde_json::json!({
        "id": "t", "type": "text", "name": "T", "xMm": 20, "yMm": 20, "wMm": 80, "hMm": 10,
        "anchor": "top", "props": { "content": { "paragraphs": paragraphs } }
    }))
    .unwrap()
}

#[test]
fn oversized_rich_text_is_refused() {
    let many_runs: Vec<_> = (0..201)
        .map(|_| serde_json::json!({ "text": "a" }))
        .collect();
    let long = "x".repeat(validate::MAX_TEXT_CHARS + 1);
    for paragraphs in [
        serde_json::json!([{ "runs": many_runs }]),
        serde_json::json!([{ "runs": [{ "text": long }] }]),
        serde_json::Value::Array(vec![serde_json::json!({ "runs": [] }); 201]),
    ] {
        let mut design = free();
        design.first_page.elements.push(text_element(paragraphs));
        assert!(validate::validate(design, DocType::Quotation).is_err());
    }
}

#[test]
fn unknown_placeholders_are_flagged_and_print_nothing() {
    let mut design = free();
    design
        .first_page
        .elements
        .push(text_element(serde_json::json!([
            { "runs": [{ "placeholder": "customer.name" }, { "placeholder": "secret.key" }] }
        ])));
    let (design, warnings) = validate::validate(design, DocType::Quotation).unwrap();
    assert!(warnings
        .iter()
        .any(|w| w.code == "unknown_placeholder" && w.detail == "secret.key"));
    let e = design.first_page.elements.last().unwrap();
    let props: TextProps = serde_json::from_value(e.props.clone()).unwrap();
    let values = HashMap::from([
        ("customer.name".to_owned(), "Sample Customer".to_owned()),
        ("secret.key".to_owned(), "LEAK".to_owned()),
    ]);
    let rendered = richtext::render(
        &props.content,
        &defaults(),
        &Brand::default(),
        &values,
        &validate::placeholders(),
    );
    let text: String = rendered[0].runs.iter().map(|r| r.text.as_str()).collect();
    assert_eq!(text, "Sample Customer");
}

fn defaults() -> richtext::Defaults {
    richtext::Defaults {
        font: FontFamily::NotoSans,
        size: 8.5,
        bold: false,
        colour: "#000000".into(),
        align: Align::Left,
        line_height: 1.0,
        opacity: 1.0,
    }
}

fn run(text: &str, marks: Marks) -> Run {
    Run {
        text: Some(text.into()),
        placeholder: None,
        marks,
    }
}

#[test]
fn normalising_merges_identical_runs_and_drops_empty_ones() {
    let bold = Marks {
        bold: true,
        ..Marks::default()
    };
    let mut p = Paragraph {
        runs: vec![
            run("a", bold.clone()),
            run("", Marks::default()),
            run("b", bold.clone()),
            run("c", Marks::default()),
            Run {
                text: None,
                placeholder: Some("doc.number".into()),
                marks: Marks::default(),
            },
            run("d", Marks::default()),
            run("e", Marks::default()),
        ],
        ..Paragraph::default()
    };
    richtext::normalise(&mut p);
    let texts: Vec<_> = p.runs.iter().map(|r| r.text.clone()).collect();
    assert_eq!(
        texts,
        vec![Some("ab".into()), Some("c".into()), None, Some("de".into())]
    );
}

#[test]
fn italic_is_never_asked_of_devanagari_and_lists_number_by_level() {
    let italic = Marks {
        italic: true,
        bold: true,
        ..Marks::default()
    };
    let text = RichText {
        paragraphs: vec![
            Paragraph {
                list: ListType::Numbered,
                level: 1,
                runs: vec![run("Hello नमस्कार world", italic)],
                ..Paragraph::default()
            },
            Paragraph {
                list: ListType::Numbered,
                level: 2,
                runs: vec![run("x", Marks::default())],
                ..Paragraph::default()
            },
            Paragraph {
                list: ListType::Numbered,
                level: 1,
                runs: vec![run("y", Marks::default())],
                ..Paragraph::default()
            },
        ],
    };
    let out = richtext::render(&text, &defaults(), &Brand::default(), &HashMap::new(), &[]);
    let segments: Vec<_> = out[0]
        .runs
        .iter()
        .map(|r| (r.text.as_str(), r.italic, r.bold))
        .collect();
    assert_eq!(
        segments,
        vec![
            ("Hello ", true, true),
            ("नमस्कार ", false, true),
            ("world", true, true)
        ]
    );
    let markers: Vec<_> = out.iter().map(|p| p.marker.clone().unwrap()).collect();
    assert_eq!(markers, vec!["1.", "a.", "2."]);
    assert_eq!(out[1].indent_mm, richtext::INDENT_MM);
}

#[test]
fn brand_tokens_resolve_and_contrast_is_measured() {
    let brand = Brand {
        primary: Some("#1f4e79".into()),
        ..Brand::default()
    };
    assert_eq!(
        validate::resolve_colour("brand.primary", &brand).as_deref(),
        Some("#1F4E79")
    );
    assert_eq!(validate::resolve_colour("brand.accent", &brand), None);
    assert!((validate::contrast("#000000", "#FFFFFF") - 21.0).abs() < 0.01);
    assert!(validate::contrast("#EEEEEE", "#FFFFFF") < 3.0);
}

#[test]
fn low_contrast_outside_a_tax_invoice_is_allowed_with_a_warning() {
    let json = std::fs::read_to_string(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("design/fixtures/invalid/ti-low-contrast.json"),
    )
    .unwrap();
    let accepted = accept(&json, DocType::Quotation);
    assert!(!accepted.fallback);
    assert!(accepted.warnings.iter().any(|w| w.code == "low_contrast"));
}

#[test]
fn a_hidden_required_element_is_refused_on_a_tax_invoice_only() {
    let mut design = free();
    let company = design
        .first_page
        .elements
        .iter_mut()
        .find(|e| e.kind == ElementType::CompanyInfo)
        .unwrap();
    company.hidden = true;
    let refused = validate::validate(design.clone(), DocType::TaxInvoice).unwrap_err();
    assert!(refused.iter().any(|w| w.code == "required_hidden"));
    assert!(validate::validate(design, DocType::Quotation).is_ok());
}

#[test]
fn the_placeholder_list_is_shared_and_sane() {
    let list = validate::placeholders();
    assert!(list.contains(&"customer.name".to_owned()));
    assert!(list.contains(&"doc.number".to_owned()));
    let unique: std::collections::HashSet<_> = list.iter().collect();
    assert_eq!(unique.len(), list.len());
}
