//! Rich text: normalisation and the render form handed to Typst.
//!
//! Typst is the line-break authority. Runs are split by script so that italic is never asked of
//! Devanagari (Noto Sans Devanagari has no italic face and faces are never synthesised).

use std::collections::HashMap;

use serde::Serialize;

use super::model::*;
use super::validate::resolve_colour;

/// Drops empty text runs and merges adjacent text runs with identical marks.
pub fn normalise(paragraph: &mut Paragraph) {
    let mut out: Vec<Run> = Vec::with_capacity(paragraph.runs.len());
    for run in paragraph.runs.drain(..) {
        if run.text.as_deref() == Some("") {
            continue;
        }
        if let (Some(last), Some(text)) = (out.last_mut(), run.text.as_deref()) {
            if let Some(previous) = last.text.as_mut().filter(|_| last.marks == run.marks) {
                previous.push_str(text);
                continue;
            }
        }
        out.push(run);
    }
    paragraph.runs = out;
}

/// Base text settings of the element the text sits in.
#[derive(Debug, Clone)]
pub struct Defaults {
    pub font: FontFamily,
    pub size: f64,
    pub bold: bool,
    pub colour: String,
    pub align: Align,
    pub line_height: f64,
    pub opacity: f64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RenderRun {
    pub text: String,
    /// `number` or `count`: a page counter instead of text.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page: Option<&'static str>,
    pub font: &'static str,
    pub size: f64,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strike: bool,
    pub sup: bool,
    pub sub: bool,
    pub fill: String,
    pub highlight: Option<String>,
    pub tracking: f64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RenderParagraph {
    pub align: Align,
    pub leading: f64,
    pub above: f64,
    pub below: f64,
    pub indent_mm: f64,
    pub marker: Option<String>,
    pub runs: Vec<RenderRun>,
}

/// Indent of one level (list markers sit in a fixed 5 mm column). Fixed geometry, mm.
pub const INDENT_MM: f64 = 5.0;

pub fn family_name(font: FontFamily) -> &'static str {
    match font {
        FontFamily::NotoSans => "Noto Sans",
        FontFamily::NotoSansDevanagari => "Noto Sans Devanagari",
    }
}

fn is_devanagari(c: char) -> bool {
    ('\u{0900}'..='\u{097F}').contains(&c) || ('\u{A8E0}'..='\u{A8FF}').contains(&c)
}

/// Splits text into maximal Devanagari / other segments. Spaces and punctuation join the run
/// they follow, so words are never broken apart.
pub fn script_segments(text: &str) -> Vec<(bool, String)> {
    let mut out: Vec<(bool, String)> = Vec::new();
    for c in text.chars() {
        let deva = if is_devanagari(c) {
            Some(true)
        } else if c.is_alphanumeric() {
            Some(false)
        } else {
            None
        };
        match (out.last_mut(), deva) {
            (Some(last), None) => last.1.push(c),
            (Some(last), Some(d)) if last.0 == d => last.1.push(c),
            (_, d) => out.push((d.unwrap_or(false), c.to_string())),
        }
    }
    out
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

fn marker(list: ListType, level: u8, number: usize) -> Option<String> {
    match list {
        ListType::None => None,
        ListType::Bullet => Some(["•", "–", "·"][usize::from(level.clamp(1, 3)) - 1].into()),
        ListType::Numbered => Some(match level {
            1 => format!("{number}."),
            2 => format!("{}.", letters(number)),
            _ => format!("{}.", roman(number)),
        }),
    }
}

fn letters(mut n: usize) -> String {
    let mut s = String::new();
    while n > 0 {
        n -= 1;
        s.insert(0, char::from(b'a' + (n % 26) as u8));
        n /= 26;
    }
    s
}

fn roman(mut n: usize) -> String {
    let table = [
        (1000, "m"),
        (900, "cm"),
        (500, "d"),
        (400, "cd"),
        (100, "c"),
        (90, "xc"),
        (50, "l"),
        (40, "xl"),
        (10, "x"),
        (9, "ix"),
        (5, "v"),
        (4, "iv"),
        (1, "i"),
    ];
    let mut s = String::new();
    for (value, digits) in table {
        while n >= value {
            s.push_str(digits);
            n -= value;
        }
    }
    s
}

/// Rich text → paragraphs of resolved runs. Placeholders take the payload's value (unknown ones
/// print nothing) and keep their marks.
pub fn render(
    text: &RichText,
    defaults: &Defaults,
    brand: &Brand,
    values: &HashMap<String, String>,
    known: &[String],
) -> Vec<RenderParagraph> {
    let mut counters = [0usize; 3];
    let mut out = Vec::with_capacity(text.paragraphs.len());
    for p in &text.paragraphs {
        let level = usize::from(p.level.clamp(1, 3)) - 1;
        let number = if p.list == ListType::Numbered {
            counters[level] += 1;
            for deeper in counters.iter_mut().skip(level + 1) {
                *deeper = 0;
            }
            counters[level]
        } else {
            counters = [0; 3];
            0
        };
        let listed = p.list != ListType::None;
        let indent = f64::from(p.indent) * INDENT_MM
            + if listed {
                level as f64 * INDENT_MM
            } else {
                0.0
            };
        let mut runs = Vec::new();
        for run in &p.runs {
            let m = &run.marks;
            let fill = m
                .color
                .as_deref()
                .and_then(|c| resolve_colour(c, brand))
                .unwrap_or_else(|| defaults.colour.clone());
            let base = RenderRun {
                text: String::new(),
                page: None,
                font: family_name(m.font_family.unwrap_or(defaults.font)),
                size: m.font_size.unwrap_or(defaults.size),
                bold: m.bold || defaults.bold,
                italic: m.italic,
                underline: m.underline,
                strike: m.strike,
                sup: m.superscript,
                sub: m.subscript,
                fill: alpha(&fill, defaults.opacity),
                highlight: m
                    .highlight
                    .as_deref()
                    .and_then(|c| resolve_colour(c, brand))
                    .map(|c| alpha(&c, defaults.opacity)),
                tracking: m.letter_spacing.unwrap_or(0.0),
            };
            let content = match (&run.text, &run.placeholder) {
                (Some(t), _) => t.clone(),
                (None, Some(name)) if name == "page.number" || name == "page.count" => {
                    runs.push(RenderRun {
                        page: Some(if name == "page.number" {
                            "number"
                        } else {
                            "count"
                        }),
                        ..base
                    });
                    continue;
                }
                (None, Some(name)) if known.iter().any(|k| k == name) => {
                    values.get(name).cloned().unwrap_or_default()
                }
                _ => String::new(),
            };
            for (deva, segment) in script_segments(&content) {
                runs.push(RenderRun {
                    text: segment,
                    italic: base.italic && !deva,
                    ..base.clone()
                });
            }
        }
        out.push(RenderParagraph {
            align: p.align.unwrap_or(defaults.align),
            leading: p.line_height.unwrap_or(defaults.line_height),
            above: p.space_before_pt,
            below: p.space_after_pt,
            indent_mm: indent,
            marker: marker(p.list, p.level, number),
            runs,
        });
    }
    out
}
