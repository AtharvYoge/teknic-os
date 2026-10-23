//! The layout plan for a free design, handed to `pdf/designed.typ` inside data.json.
//!
//! Flow rule (docs/document-designer.md, "Flow rule"):
//! - Elements wholly inside the header zone (above the top margin, or above the bottom of the
//!   repeated header band) are placed absolutely on the page.
//! - The other top-anchored elements are grouped into bands: elements whose vertical ranges
//!   overlap share a band. Bands keep the design's gaps between them.
//! - A band is as tall as its reserved height, or taller when an element's content needs more;
//!   everything below then moves down by the difference (the elements below overlap
//!   horizontally by construction: the band is full width).
//! - The first table-like flow element of a band (items, spiral spec, HSN summary, notes) may
//!   split across pages; the next pages use the continuation design.
//! - Bottom-anchored elements print together on the last page, pinned to the bottom margin, and
//!   move whole to a new page when they do not fit.

use std::collections::HashMap;

use serde_json::{json, Value};

use super::model::*;
use super::richtext::{self, Defaults};
use super::validate::{resolve_colour, Warning};

pub struct Inputs<'a> {
    pub values: &'a HashMap<String, String>,
    pub known: &'a [String],
    /// SHA-256 → path in the Typst world, for the assets the request carried.
    pub assets: &'a HashMap<String, String>,
}

const BODY_FONT: f64 = 8.5;

fn colour(value: &Option<String>, brand: &Brand, fallback: &str) -> String {
    value
        .as_deref()
        .and_then(|c| resolve_colour(c, brand))
        .unwrap_or_else(|| fallback.to_owned())
}

fn alpha(colour: &str, opacity: f64) -> String {
    if opacity >= 1.0 {
        colour.to_owned()
    } else {
        format!(
            "{colour}{:02X}",
            (opacity.clamp(0.0, 1.0) * 255.0).round() as u8
        )
    }
}

fn stroke(border: &Option<Border>, brand: &Brand, opacity: f64) -> Value {
    match border {
        Some(b) if b.width_pt > 0.0 => json!({
            "widthPt": b.width_pt,
            "fill": alpha(&colour(&Some(b.color.clone()), brand, "#000000"), opacity),
            "dash": match b.style {
                BorderStyle::Solid => "solid",
                BorderStyle::Dashed => "dashed",
                BorderStyle::Dotted => "dotted",
            },
        }),
        _ => Value::Null,
    }
}

fn defaults(e: &Element, brand: &Brand) -> Defaults {
    let s = &e.style;
    Defaults {
        font: s.font_family.unwrap_or(FontFamily::NotoSans),
        size: s.font_size.unwrap_or(BODY_FONT),
        bold: s.font_weight == Some(Weight::Bold),
        colour: colour(&s.color, brand, "#000000"),
        align: s.align.unwrap_or(Align::Left),
        line_height: s.line_height.unwrap_or(1.0),
        opacity: s.opacity.unwrap_or(1.0),
    }
}

fn item(e: &Element, brand: &Brand, inputs: &Inputs, warnings: &mut Vec<Warning>) -> Value {
    let d = defaults(e, brand);
    let s = &e.style;
    let rich = |text: &RichText| richtext::render(text, &d, brand, inputs.values, inputs.known);
    let asset = |sha: &str, warnings: &mut Vec<Warning>| match inputs.assets.get(sha) {
        Some(path) => Value::String(path.clone()),
        None => {
            warnings.push(Warning {
                code: "asset_missing",
                element: Some(e.id.clone()),
                detail: String::new(),
            });
            Value::Null
        }
    };
    let data = match e.kind {
        ElementType::Text => {
            let p: TextProps = serde_json::from_value(e.props.clone()).unwrap_or_default();
            let fit = match p.fit {
                TextFit::None => Value::Null,
                TextFit::Shrink {
                    min_size,
                    max_lines,
                } => json!({ "minSize": min_size, "maxLines": max_lines }),
            };
            json!({ "paragraphs": rich(&p.content), "fit": fit })
        }
        ElementType::Image => match serde_json::from_value::<ImageProps>(e.props.clone()) {
            Ok(p) => json!({ "path": asset(&p.asset, warnings), "fit": p.fit }),
            Err(_) => json!({ "path": null, "fit": "fit" }),
        },
        ElementType::Line | ElementType::Rectangle | ElementType::Divider => {
            let p: ShapeProps = serde_json::from_value(e.props.clone()).unwrap_or_default();
            json!({ "stroke": stroke(&p.stroke, brand, d.opacity) })
        }
        ElementType::ItemsTable => e.props.clone(),
        ElementType::HeaderBand => json!({}),
        _ => {
            let p: BlockProps = serde_json::from_value(e.props.clone()).unwrap_or_default();
            json!({
                "heading": p.heading.as_ref().map(rich),
                "caption": p.caption.as_ref().map(rich),
                "path": p.asset.as_deref().map(|sha| asset(sha, warnings)),
                "logo": match e.kind {
                    ElementType::LogoEnglish => json!(0),
                    ElementType::LogoMarathi => json!(1),
                    _ => Value::Null,
                },
            })
        }
    };
    let header_fill = if e.kind == ElementType::ItemsTable {
        serde_json::from_value::<TableProps>(e.props.clone())
            .ok()
            .and_then(|t| t.header_fill)
            .map(|c| colour(&Some(c), brand, "#FFFFFF"))
    } else {
        None
    };
    let background = s
        .background
        .as_ref()
        .map(|c| alpha(&colour(&Some(c.clone()), brand, "#FFFFFF"), d.opacity));
    json!({
        "id": e.id,
        "kind": e.kind,
        "xMm": e.x_mm,
        "yMm": e.y_mm,
        "wMm": e.w_mm,
        "hMm": e.h_mm,
        "rotation": e.rotation_deg,
        "style": {
            "font": richtext::family_name(d.font),
            "size": d.size,
            "bold": d.bold,
            "fill": alpha(&d.colour, d.opacity),
            "align": d.align,
            "leading": d.line_height,
            "padMm": s.padding_mm.unwrap_or(0.0),
            "stroke": stroke(&s.border, brand, d.opacity),
            "background": background,
            "radiusMm": s.corner_radius_mm.unwrap_or(0.0),
            "headerFill": header_fill,
        },
        "data": data,
    })
}

fn breakable(kind: ElementType) -> bool {
    matches!(
        kind,
        ElementType::ItemsTable
            | ElementType::SpiralSpecTable
            | ElementType::HsnSummary
            | ElementType::Notes
    )
}

fn relative(mut value: Value, dx: f64, dy: f64) -> Value {
    value["dxMm"] = json!(dx);
    value["dyMm"] = json!(dy);
    value
}

/// Builds the plan. The design must already be validated.
pub fn build(design: &Design, inputs: &Inputs, warnings: &mut Vec<Warning>) -> Value {
    let brand = &design.brand;
    let m = design.page.margins_mm;
    let visible: Vec<&Element> = design
        .first_page
        .elements
        .iter()
        .filter(|e| !e.hidden)
        .collect();
    let header = design
        .continuation
        .repeat_header
        .then(|| {
            visible
                .iter()
                .filter(|e| e.kind == ElementType::HeaderBand && e.anchor == Anchor::Top)
                .min_by(|a, b| a.y_mm.total_cmp(&b.y_mm))
        })
        .flatten();
    let zone = header.map_or(m.top, |h| (h.y_mm + h.h_mm + 2.0).max(m.top));

    let mut fixed = Vec::new();
    let mut body: Vec<&Element> = Vec::new();
    let mut bottom: Vec<&Element> = Vec::new();
    for e in &visible {
        if e.anchor == Anchor::Bottom {
            bottom.push(e);
        } else if e.y_mm + e.h_mm <= zone + 0.01 {
            fixed.push(item(e, brand, inputs, warnings));
        } else {
            body.push(e);
        }
    }
    let mut later: Vec<Value> = if header.is_some() {
        fixed.clone()
    } else {
        Vec::new()
    };
    later.extend(
        design
            .continuation
            .elements
            .iter()
            .filter(|e| !e.hidden)
            .map(|e| item(e, brand, inputs, warnings)),
    );

    // Stable sort keeps z-order among elements at the same height.
    body.sort_by(|a, b| a.y_mm.total_cmp(&b.y_mm));
    let mut bands: Vec<(f64, f64, Vec<&Element>)> = Vec::new();
    for e in body {
        match bands.last_mut() {
            Some((_, bottom_mm, members)) if e.y_mm < *bottom_mm - 0.01 => {
                *bottom_mm = bottom_mm.max(e.y_mm + e.h_mm);
                members.push(e);
            }
            _ => bands.push((e.y_mm, e.y_mm + e.h_mm, vec![e])),
        }
    }
    let mut previous = zone;
    let mut planned = Vec::new();
    for (top, bottom_mm, mut members) in bands {
        // Restore z-order (array order) within the band.
        members.sort_by_key(|e| design.first_page.elements.iter().position(|x| x.id == e.id));
        let breaker = members.iter().position(|e| breakable(e.kind));
        let items: Vec<Value> = members
            .iter()
            .map(|e| {
                relative(
                    item(e, brand, inputs, warnings),
                    e.x_mm - m.left,
                    e.y_mm - top,
                )
            })
            .collect();
        planned.push(json!({
            "gapMm": (top - previous).max(0.0),
            "heightMm": bottom_mm - top,
            "breaker": breaker,
            "items": items,
        }));
        previous = bottom_mm;
    }

    let bottom_plan = if bottom.is_empty() {
        Value::Null
    } else {
        let top = bottom.iter().map(|e| e.y_mm).fold(f64::INFINITY, f64::min);
        let end = bottom
            .iter()
            .map(|e| e.y_mm + e.h_mm)
            .fold(f64::NEG_INFINITY, f64::max);
        json!({
            "heightMm": end - top,
            "items": bottom
                .iter()
                .map(|e| relative(item(e, brand, inputs, warnings), e.x_mm - m.left, e.y_mm - top))
                .collect::<Vec<_>>(),
        })
    };

    json!({
        "margins": { "top": zone, "right": m.right, "bottom": m.bottom, "left": m.left },
        "firstFixed": fixed,
        "laterFixed": later,
        "bands": planned,
        "bottom": bottom_plan,
    })
}
