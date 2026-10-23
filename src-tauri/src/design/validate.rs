//! Strict validation. A design that cannot be trusted is never printed: the caller falls back to
//! Classic and shows a warning. Out-of-range numbers are clamped (with a warning); structural
//! problems, bad colours and Tax Invoice violations reject the whole design.

use std::collections::HashSet;

use serde::Serialize;

use super::model::*;
use super::richtext;

pub const MAX_DESIGN_BYTES: usize = 1024 * 1024;
pub const MAX_ELEMENTS: usize = 200;
pub const MAX_PARAGRAPHS: usize = 200;
pub const MAX_RUNS: usize = 200;
pub const MAX_TEXT_CHARS: usize = 10_000;
pub const MIN_REQUIRED_FONT_PT: f64 = 6.0;
pub const MIN_REQUIRED_CONTRAST: f64 = 3.0;

/// Placeholders a text may use. Shared with the editor.
pub const PLACEHOLDERS_JSON: &str = include_str!("../../design/placeholders.json");

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DocType {
    Quotation,
    ProformaInvoice,
    TaxInvoice,
}

impl DocType {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "QUOTATION" => Some(Self::Quotation),
            "PROFORMA_INVOICE" => Some(Self::ProformaInvoice),
            "TAX_INVOICE" => Some(Self::TaxInvoice),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Warning {
    pub code: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub element: Option<String>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub detail: String,
}

fn warn(code: &'static str, element: Option<&str>, detail: impl Into<String>) -> Warning {
    Warning {
        code,
        element: element.map(str::to_owned),
        detail: detail.into(),
    }
}

/// Elements a Tax Invoice must print. They may be moved, resized and restyled, never removed.
pub const TAX_INVOICE_REQUIRED: [ElementType; 5] = [
    ElementType::CompanyInfo,
    ElementType::DocMeta,
    ElementType::BillTo,
    ElementType::ItemsTable,
    ElementType::HsnSummary,
];
pub const TAX_INVOICE_REQUIRED_COLUMNS: [Column; 2] = [Column::Hsn, Column::Gst];

pub fn placeholders() -> Vec<String> {
    serde_json::from_str(PLACEHOLDERS_JSON).expect("placeholders.json is a string array")
}

pub fn parse(json: &str) -> Result<Design, Warning> {
    if json.len() > MAX_DESIGN_BYTES {
        return Err(warn("too_large", None, ""));
    }
    serde_json::from_str(json).map_err(|error| warn("malformed", None, error.to_string()))
}

/// `#RRGGBB` or a brand token.
pub fn is_colour(value: &str) -> bool {
    is_hex(value) || brand_key(value).is_some()
}

fn is_hex(value: &str) -> bool {
    value.len() == 7 && value.starts_with('#') && value[1..].chars().all(|c| c.is_ascii_hexdigit())
}

fn brand_key(value: &str) -> Option<&str> {
    match value.strip_prefix("brand.")? {
        key @ ("primary" | "secondary" | "accent" | "text" | "muted") => Some(key),
        _ => None,
    }
}

pub fn resolve_colour(value: &str, brand: &Brand) -> Option<String> {
    if is_hex(value) {
        return Some(value.to_ascii_uppercase());
    }
    let found = match brand_key(value)? {
        "primary" => &brand.primary,
        "secondary" => &brand.secondary,
        "accent" => &brand.accent,
        "text" => &brand.text,
        _ => &brand.muted,
    };
    found
        .as_deref()
        .filter(|c| is_hex(c))
        .map(str::to_ascii_uppercase)
}

fn luminance(hex: &str) -> f64 {
    let channel = |i: usize| {
        let v = f64::from(u8::from_str_radix(&hex[i..i + 2], 16).unwrap_or(0)) / 255.0;
        if v <= 0.03928 {
            v / 12.92
        } else {
            ((v + 0.055) / 1.055).powf(2.4)
        }
    };
    0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
}

/// WCAG contrast ratio of two `#RRGGBB` colours, 1..=21.
pub fn contrast(a: &str, b: &str) -> f64 {
    let (la, lb) = (luminance(a), luminance(b));
    let (hi, lo) = if la > lb { (la, lb) } else { (lb, la) };
    (hi + 0.05) / (lo + 0.05)
}

fn clamp(value: &mut f64, lo: f64, hi: f64, code: &'static str, id: &str, out: &mut Vec<Warning>) {
    let clamped = value.clamp(lo, hi);
    if clamped != *value {
        out.push(warn(code, Some(id), format!("{value} -> {clamped}")));
        *value = clamped;
    }
}

struct Ctx {
    known: HashSet<String>,
    warnings: Vec<Warning>,
}

/// Validates and normalises in place. `Err` lists why the design must not be printed.
pub fn validate(mut design: Design, doc: DocType) -> Result<(Design, Vec<Warning>), Vec<Warning>> {
    let mut errors = Vec::new();
    if design.version != SCHEMA_VERSION {
        return Err(vec![warn("version", None, design.version.to_string())]);
    }
    for colour in [
        &design.brand.primary,
        &design.brand.secondary,
        &design.brand.accent,
        &design.brand.text,
        &design.brand.muted,
    ]
    .into_iter()
    .flatten()
    {
        if !is_hex(colour) {
            errors.push(warn("colour", None, colour.clone()));
        }
    }
    let brand = design.brand.clone();
    let mut ctx = Ctx {
        known: placeholders().into_iter().collect(),
        warnings: Vec::new(),
    };
    let m = &mut design.page.margins_mm;
    for side in [&mut m.top, &mut m.right, &mut m.bottom, &mut m.left] {
        clamp(side, 0.0, 60.0, "margin_clamped", "page", &mut ctx.warnings);
    }
    let mut ids = HashSet::new();
    for list in [
        &mut design.first_page.elements,
        &mut design.continuation.elements,
    ] {
        if list.len() > MAX_ELEMENTS {
            errors.push(warn("too_many_elements", None, list.len().to_string()));
            continue;
        }
        for element in list.iter_mut() {
            if !ids.insert(element.id.clone()) {
                errors.push(warn("duplicate_id", Some(&element.id), ""));
            }
            element_checks(element, &mut ctx, &mut errors);
        }
    }
    if doc == DocType::TaxInvoice {
        tax_invoice_checks(&design, &brand, &mut errors);
    }
    let warnings = ctx.warnings;
    if errors.is_empty() {
        Ok((design, warnings))
    } else {
        Err(errors)
    }
}

fn element_checks(e: &mut Element, ctx: &mut Ctx, errors: &mut Vec<Warning>) {
    let id = e.id.clone();
    let bad_id = e.id.is_empty()
        || e.id.chars().count() > 64
        || e.name.chars().count() > 120
        || e.group_id
            .as_ref()
            .is_some_and(|g| g.is_empty() || g.len() > 64);
    if bad_id {
        errors.push(warn("identity", Some(&id), ""));
        return;
    }
    let w = &mut ctx.warnings;
    clamp(&mut e.w_mm, 1.0, PAGE_WIDTH_MM, "bounds_clamped", &id, w);
    clamp(&mut e.h_mm, 0.1, PAGE_HEIGHT_MM, "bounds_clamped", &id, w);
    clamp(
        &mut e.x_mm,
        0.0,
        PAGE_WIDTH_MM - e.w_mm,
        "bounds_clamped",
        &id,
        w,
    );
    clamp(
        &mut e.y_mm,
        0.0,
        PAGE_HEIGHT_MM - e.h_mm,
        "bounds_clamped",
        &id,
        w,
    );
    if !e.kind.is_design() && e.rotation_deg != 0.0 {
        w.push(warn("rotation_ignored", Some(&id), ""));
        e.rotation_deg = 0.0;
    }
    let mut r = e.rotation_deg % 360.0;
    if r > 180.0 {
        r -= 360.0;
    } else if r <= -180.0 {
        r += 360.0;
    }
    e.rotation_deg = r;
    style_checks(&mut e.style, &id, ctx, errors);
    props_checks(e, ctx, errors);
}

fn colour_ok(value: &Option<String>, id: &str, errors: &mut Vec<Warning>) {
    if let Some(c) = value {
        if !is_colour(c) {
            errors.push(warn("colour", Some(id), c.clone()));
        }
    }
}

fn style_checks(s: &mut Style, id: &str, ctx: &mut Ctx, errors: &mut Vec<Warning>) {
    let w = &mut ctx.warnings;
    if let Some(v) = s.font_size.as_mut() {
        clamp(v, 4.0, 96.0, "font_size_clamped", id, w);
    }
    if let Some(v) = s.line_height.as_mut() {
        clamp(v, 0.8, 3.0, "line_height_clamped", id, w);
    }
    if let Some(v) = s.padding_mm.as_mut() {
        clamp(v, 0.0, 20.0, "padding_clamped", id, w);
    }
    if let Some(v) = s.corner_radius_mm.as_mut() {
        clamp(v, 0.0, 50.0, "radius_clamped", id, w);
    }
    if let Some(v) = s.opacity.as_mut() {
        clamp(v, 0.0, 1.0, "opacity_clamped", id, w);
    }
    if let Some(b) = s.border.as_mut() {
        clamp(&mut b.width_pt, 0.0, 10.0, "border_clamped", id, w);
        colour_ok(&Some(b.color.clone()), id, errors);
    }
    colour_ok(&s.color, id, errors);
    colour_ok(&s.background, id, errors);
}

fn typed<T: serde::de::DeserializeOwned>(
    props: &serde_json::Value,
    id: &str,
    errors: &mut Vec<Warning>,
) -> Option<T> {
    let value = if props.is_null() {
        serde_json::json!({})
    } else {
        props.clone()
    };
    match serde_json::from_value(value) {
        Ok(v) => Some(v),
        Err(error) => {
            errors.push(warn("props", Some(id), error.to_string()));
            None
        }
    }
}

fn store<T: Serialize>(e: &mut Element, value: &T) {
    e.props = serde_json::to_value(value).expect("props serialise");
}

fn is_sha(value: &str) -> bool {
    value.len() == 64 && value.chars().all(|c| matches!(c, '0'..='9' | 'a'..='f'))
}

fn props_checks(e: &mut Element, ctx: &mut Ctx, errors: &mut Vec<Warning>) {
    let id = e.id.clone();
    use ElementType as T;
    match e.kind {
        T::Text => {
            if let Some(mut p) = typed::<TextProps>(&e.props, &id, errors) {
                rich_checks(&mut p.content, &id, ctx, errors);
                if let TextFit::Shrink {
                    min_size,
                    max_lines,
                } = &mut p.fit
                {
                    clamp(
                        min_size,
                        4.0,
                        96.0,
                        "font_size_clamped",
                        &id,
                        &mut ctx.warnings,
                    );
                    *max_lines = (*max_lines).clamp(1, 100);
                }
                store(e, &p);
            }
        }
        T::Image => {
            if let Some(p) = typed::<ImageProps>(&e.props, &id, errors) {
                if !is_sha(&p.asset) {
                    errors.push(warn("asset", Some(&id), ""));
                }
                store(e, &p);
            }
        }
        T::Line | T::Rectangle | T::Divider => {
            if let Some(mut p) = typed::<ShapeProps>(&e.props, &id, errors) {
                if let Some(b) = p.stroke.as_mut() {
                    clamp(
                        &mut b.width_pt,
                        0.0,
                        10.0,
                        "border_clamped",
                        &id,
                        &mut ctx.warnings,
                    );
                    colour_ok(&Some(b.color.clone()), &id, errors);
                }
                store(e, &p);
            }
        }
        T::HeaderBand => {
            if let Some(p) = typed::<HeaderBandProps>(&e.props, &id, errors) {
                store(e, &p);
            }
        }
        T::ItemsTable => {
            if let Some(mut p) = typed::<TableProps>(&e.props, &id, errors) {
                let mut seen = HashSet::new();
                if p.columns.is_empty() || p.columns.len() > 10 {
                    errors.push(warn("columns", Some(&id), ""));
                }
                for c in &mut p.columns {
                    if !seen.insert(c.key) {
                        errors.push(warn("columns", Some(&id), "duplicate"));
                    }
                    clamp(
                        &mut c.width,
                        0.0,
                        100.0,
                        "column_clamped",
                        &id,
                        &mut ctx.warnings,
                    );
                }
                colour_ok(&p.header_fill, &id, errors);
                store(e, &p);
            }
        }
        _ => {
            if let Some(mut p) = typed::<BlockProps>(&e.props, &id, errors) {
                for rich in [p.heading.as_mut(), p.caption.as_mut()]
                    .into_iter()
                    .flatten()
                {
                    rich_checks(rich, &id, ctx, errors);
                }
                let slot = matches!(e.kind, T::LogoEnglish | T::LogoMarathi);
                if let Some(asset) = &p.asset {
                    if !slot || !is_sha(asset) {
                        errors.push(warn("asset", Some(&id), ""));
                    }
                }
                store(e, &p);
            }
        }
    }
}

fn rich_checks(text: &mut RichText, id: &str, ctx: &mut Ctx, errors: &mut Vec<Warning>) {
    if text.paragraphs.len() > MAX_PARAGRAPHS {
        errors.push(warn("too_many_paragraphs", Some(id), ""));
        return;
    }
    let mut chars = 0usize;
    for p in &mut text.paragraphs {
        if p.runs.len() > MAX_RUNS {
            errors.push(warn("too_many_runs", Some(id), ""));
            return;
        }
        let w = &mut ctx.warnings;
        if let Some(v) = p.line_height.as_mut() {
            clamp(v, 0.8, 3.0, "line_height_clamped", id, w);
        }
        clamp(&mut p.space_before_pt, 0.0, 72.0, "spacing_clamped", id, w);
        clamp(&mut p.space_after_pt, 0.0, 72.0, "spacing_clamped", id, w);
        p.indent = p.indent.min(3);
        p.level = p.level.clamp(1, 3);
        for run in &mut p.runs {
            match (&run.text, &run.placeholder) {
                (Some(t), None) => chars += t.chars().count(),
                (None, Some(name)) => {
                    if name.len() > 64 {
                        errors.push(warn("placeholder", Some(id), ""));
                    } else if !ctx.known.contains(name) {
                        ctx.warnings
                            .push(warn("unknown_placeholder", Some(id), name.clone()));
                    }
                }
                _ => errors.push(warn("run", Some(id), "text xor placeholder")),
            }
            let m = &mut run.marks;
            if m.superscript && m.subscript {
                m.subscript = false;
                ctx.warnings.push(warn("sub_and_super", Some(id), ""));
            }
            if let Some(v) = m.font_size.as_mut() {
                clamp(v, 4.0, 96.0, "font_size_clamped", id, &mut ctx.warnings);
            }
            if let Some(v) = m.letter_spacing.as_mut() {
                clamp(v, -2.0, 10.0, "spacing_clamped", id, &mut ctx.warnings);
            }
            colour_ok(&m.color, id, errors);
            colour_ok(&m.highlight, id, errors);
        }
        if chars > MAX_TEXT_CHARS {
            errors.push(warn("text_too_long", Some(id), ""));
            return;
        }
        richtext::normalise(p);
    }
}

/// Effective text colours of an element against its background, for the contrast guard.
fn text_colours(e: &Element, brand: &Brand) -> Vec<(String, String, f64)> {
    let background = e
        .style
        .background
        .as_deref()
        .and_then(|c| resolve_colour(c, brand))
        .unwrap_or_else(|| "#FFFFFF".into());
    let base = e
        .style
        .color
        .as_deref()
        .and_then(|c| resolve_colour(c, brand))
        .unwrap_or_else(|| "#000000".into());
    let size = e.style.font_size.unwrap_or(8.5);
    let mut out = vec![(base.clone(), background.clone(), size)];
    if let Ok(props) = serde_json::from_value::<BlockProps>(e.props.clone()) {
        for rich in [props.heading, props.caption].into_iter().flatten() {
            for run in rich.paragraphs.iter().flat_map(|p| &p.runs) {
                let fg = run
                    .marks
                    .color
                    .as_deref()
                    .and_then(|c| resolve_colour(c, brand))
                    .unwrap_or_else(|| base.clone());
                let bg = run
                    .marks
                    .highlight
                    .as_deref()
                    .and_then(|c| resolve_colour(c, brand))
                    .unwrap_or_else(|| background.clone());
                out.push((fg, bg, run.marks.font_size.unwrap_or(size)));
            }
        }
    }
    out
}

fn tax_invoice_checks(design: &Design, brand: &Brand, errors: &mut Vec<Warning>) {
    let elements = &design.first_page.elements;
    for kind in TAX_INVOICE_REQUIRED {
        let found: Vec<&Element> = elements.iter().filter(|e| e.kind == kind).collect();
        if found.is_empty() {
            errors.push(warn("required_missing", None, format!("{kind:?}")));
        }
        for e in found {
            if e.hidden {
                errors.push(warn("required_hidden", Some(&e.id), ""));
            }
            if e.style.opacity == Some(0.0) {
                errors.push(warn("required_invisible", Some(&e.id), ""));
            }
            for (fg, bg, size) in text_colours(e, brand) {
                if size < MIN_REQUIRED_FONT_PT {
                    errors.push(warn("required_too_small", Some(&e.id), size.to_string()));
                }
                if contrast(&fg, &bg) < MIN_REQUIRED_CONTRAST {
                    errors.push(warn(
                        "required_low_contrast",
                        Some(&e.id),
                        format!("{fg}/{bg}"),
                    ));
                }
            }
            if kind == ElementType::ItemsTable {
                match serde_json::from_value::<TableProps>(e.props.clone()) {
                    Ok(t) => {
                        for column in TAX_INVOICE_REQUIRED_COLUMNS {
                            if !t.columns.iter().any(|c| c.key == column) {
                                errors.push(warn(
                                    "required_column",
                                    Some(&e.id),
                                    format!("{column:?}"),
                                ));
                            }
                        }
                    }
                    Err(_) => errors.push(warn("required_column", Some(&e.id), "")),
                }
            }
        }
    }
}

/// Low-contrast warnings for documents other than a Tax Invoice (allowed, but flagged).
pub fn contrast_warnings(design: &Design) -> Vec<Warning> {
    design
        .first_page
        .elements
        .iter()
        .filter(|e| !e.hidden)
        .flat_map(|e| {
            text_colours(e, &design.brand)
                .into_iter()
                .filter(|(fg, bg, _)| contrast(fg, bg) < MIN_REQUIRED_CONTRAST)
                .map(|(fg, bg, _)| warn("low_contrast", Some(&e.id), format!("{fg}/{bg}")))
                .collect::<Vec<_>>()
        })
        .collect()
}
