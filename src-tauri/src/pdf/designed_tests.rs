//! Typst rendering of Document Designer designs (src/design).

use serde_json::{json, Value};
use typst::layout::{Frame, FrameItem, Point};

use super::*;

const ENGLISH: &str = include_str!("../../pdf/fixtures/payload-en.json");
const MARATHI: &str = include_str!("../../pdf/fixtures/payload-mr.json");
const FREE: &str = include_str!("../../design/fixtures/valid/free-rich.json");
const MM: f64 = 72.0 / 25.4;

fn with_design(base: &str, design: &Value, doc: &str) -> String {
    let mut value: Value = serde_json::from_str(base).unwrap();
    value["design"] = design.clone();
    value["documentType"] = doc.into();
    value["placeholders"] =
        json!({ "customer.name": "Sample Customer", "doc.number": "PI/2030-31/001" });
    value.to_string()
}

/// Every text run with its page, origin (pt), font family and style.
#[derive(Debug, Clone)]
struct Glyphs {
    page: usize,
    x: f64,
    y: f64,
    text: String,
    family: String,
    italic: bool,
    bold: bool,
}

fn walk(frame: &Frame, origin: Point, page: usize, out: &mut Vec<Glyphs>) {
    for (pos, item) in frame.items() {
        let at = origin + *pos;
        match item {
            FrameItem::Group(group) => walk(&group.frame, at, page, out),
            FrameItem::Text(text) => {
                let info = text.font.font().info();
                out.push(Glyphs {
                    page,
                    x: at.x.to_pt(),
                    y: at.y.to_pt(),
                    text: text.text.to_string(),
                    family: info.family.clone(),
                    italic: info.variant.style != typst::text::FontStyle::Normal,
                    bold: info.variant.weight >= typst::text::FontWeight::BOLD,
                });
            }
            _ => {}
        }
    }
}

fn glyphs(data: &str) -> (usize, Vec<Glyphs>) {
    let prepared = prepare(data, &[], &[]).unwrap();
    let document = compile(&prepared).unwrap();
    let mut out = Vec::new();
    for (i, page) in document.pages().iter().enumerate() {
        walk(&page.frame, Point::zero(), i, &mut out);
    }
    (document.pages().len(), out)
}

fn find<'a>(all: &'a [Glyphs], text: &str) -> &'a Glyphs {
    all.iter()
        .find(|g| g.text.contains(text))
        .unwrap_or_else(|| panic!("{text} not laid out"))
}

#[test]
fn the_classic_design_prints_exactly_todays_pdf() {
    for base in [ENGLISH, MARATHI] {
        for doc in ["QUOTATION", "PROFORMA_INVOICE", "TAX_INVOICE"] {
            let classic: Value = serde_json::from_str(crate::design::CLASSIC_JSON).unwrap();
            let designed = render(&with_design(base, &classic, doc), &[]).unwrap();
            assert_eq!(designed, render(base, &[]).unwrap(), "{doc}");
        }
    }
}

#[test]
fn a_refused_design_prints_classic_and_says_why() {
    let mut design: Value = serde_json::from_str(FREE).unwrap();
    design["firstPage"]["elements"]
        .as_array_mut()
        .unwrap()
        .retain(|e| e["type"] != "hsnSummary");
    let data = with_design(ENGLISH, &design, "TAX_INVOICE");
    let prepared = prepare(&data, &[], &[]).unwrap();
    assert!(prepared
        .warnings
        .iter()
        .any(|w| w.code == "required_missing"));
    assert_eq!(render(&data, &[]).unwrap(), render(ENGLISH, &[]).unwrap());
}

#[test]
fn a_free_design_renders_every_rich_text_mark_with_real_faces() {
    let design: Value = serde_json::from_str(FREE).unwrap();
    let (_, all) = glyphs(&with_design(ENGLISH, &design, "TAX_INVOICE"));
    let dear = find(&all, "Dear");
    assert!(dear.italic && dear.family == "Noto Sans", "{dear:?}");
    let name = all
        .iter()
        .find(|g| g.text.contains("Sample") && g.bold && g.y < 60.0 * MM)
        .expect("placeholder rendered bold");
    assert!(!name.italic);
    let namaskar = all
        .iter()
        .find(|g| g.text.contains("नमस्कार"))
        .expect("Devanagari laid out");
    assert_eq!(namaskar.family, "Noto Sans Devanagari");
    assert!(namaskar.bold && !namaskar.italic, "{namaskar:?}");
    assert!(all.iter().any(|g| g.text.contains("struck")));
    // Subscript and superscript digits sit lower / higher than the text around them.
    let h = find(&all, "H");
    let twos: Vec<_> = all
        .iter()
        .filter(|g| g.text == "2" && (g.y - h.y).abs() < 6.0)
        .collect();
    assert_eq!(twos.len(), 2, "{twos:?}");
    assert!(twos.iter().any(|g| g.y > h.y) && twos.iter().any(|g| g.y < h.y));
    // Numbered list marker printed.
    assert!(all.iter().any(|g| g.text == "1."));
}

fn single_text(x: f64, y: f64, word: &str) -> Value {
    let mut design: Value = serde_json::from_str(FREE).unwrap();
    design["firstPage"]["elements"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "id": "probe", "type": "text", "name": "Probe", "xMm": x, "yMm": y, "wMm": 40, "hMm": 8,
            "anchor": "top", "style": { "fontSize": 10 },
            "props": { "content": { "paragraphs": [{ "runs": [{ "text": word }] }] } }
        }));
    design
}

#[test]
fn fixed_elements_print_within_a_millimetre_of_their_design_position() {
    // In the header zone (above the top margin), and in the body where nothing above grows.
    for (x, y) in [(150.0, 2.0), (150.0, 80.0)] {
        let design = single_text(x, y, "PROBEWORD");
        let (_, all) = glyphs(&with_design(ENGLISH, &design, "QUOTATION"));
        let probe = find(&all, "PROBEWORD");
        assert_eq!(probe.page, 0);
        assert!((probe.x / MM - x).abs() < 1.0, "x {} vs {x}", probe.x / MM);
        // Baseline: the top of the box plus the first line's ascent (< 1 em of 10 pt).
        let top = probe.y / MM - 10.0 * 0.9 / MM;
        assert!(
            (top - y).abs() < 1.0 + 10.0 / MM,
            "y {} vs {y}",
            probe.y / MM
        );
    }
}

#[test]
fn a_long_table_flows_over_pages_and_pushes_what_is_below_it_down() {
    let mut value: Value = serde_json::from_str(ENGLISH).unwrap();
    let line = value["lines"][0].clone();
    let lines: Vec<Value> = (1..=90)
        .map(|n| {
            let mut l = line.clone();
            l["no"] = n.to_string().into();
            l["name"] = format!("Item {n}").into();
            l
        })
        .collect();
    value["lines"] = Value::Array(lines);
    let design = single_text(30.0, 222.0, "BELOWTABLE");
    let data = with_design(&value.to_string(), &design, "TAX_INVOICE");
    let (pages, all) = glyphs(&data);
    assert!(pages >= 3, "{pages} pages");
    let last_item = all
        .iter()
        .filter(|g| g.text.contains("Item") || g.text == "90")
        .max_by(|a, b| (a.page, a.y).partial_cmp(&(b.page, b.y)).unwrap())
        .unwrap();
    let below = find(&all, "BELOWTABLE");
    assert!(
        (below.page, below.y) > (last_item.page, last_item.y),
        "{below:?} must be after {last_item:?}"
    );
    // The bottom-anchored signature prints once, on the last page of the document body (the
    // terms, when printed as pages, follow on their own page), inside the margins.
    let terms_pages = usize::from(!value["terms"].is_null());
    let sig: Vec<_> = all
        .iter()
        .filter(|g| g.text.contains("Authorised"))
        .collect();
    assert_eq!(sig.len(), 1, "{sig:?}");
    assert_eq!(sig[0].page, pages - 1 - terms_pages);
    // Typst text boxes end at the baseline: the last baseline may sit on the bottom margin.
    assert!(sig[0].y <= (297.0 - 15.0) * MM + 0.01, "{:?}", sig[0]);
    for g in &all {
        assert!(g.x >= 0.0 && g.x < 210.0 * MM && g.y < 297.0 * MM, "{g:?}");
    }
}

#[test]
fn elements_in_a_free_design_do_not_overlap_when_nothing_grows() {
    let design: Value = serde_json::from_str(FREE).unwrap();
    let (_, all) = glyphs(&with_design(ENGLISH, &design, "QUOTATION"));
    let words = find(&all, "Rupees");
    let totals = all
        .iter()
        .filter(|g| g.page == words.page && g.text.contains("10,03,000"))
        .map(|g| g.y)
        .fold(0.0, f64::max);
    assert!(words.y > totals, "amount in words below the totals");
}

#[test]
fn a_design_image_must_match_its_hash() {
    let png =
        base64::engine::general_purpose::STANDARD.encode(include_bytes!("../../icons/32x32.png"));
    let digest = sha2::Sha256::digest(include_bytes!("../../icons/32x32.png"));
    let sha: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    let mut design: Value = serde_json::from_str(FREE).unwrap();
    design["firstPage"]["elements"].as_array_mut().unwrap().push(json!({
        "id": "img", "type": "image", "name": "Image", "xMm": 20, "yMm": 230, "wMm": 20, "hMm": 20,
        "anchor": "top", "props": { "asset": sha }
    }));
    let data = with_design(ENGLISH, &design, "QUOTATION");
    let good = PdfAsset {
        sha256: sha.clone(),
        media_type: "image/png".into(),
        data_base64: png.clone(),
    };
    assert!(render_with(&data, &[], &[good]).is_ok());
    let forged = PdfAsset {
        sha256: "0".repeat(64),
        media_type: "image/png".into(),
        data_base64: png,
    };
    assert!(render_with(&data, &[], &[forged]).is_err());
    // Without the bytes the element is skipped with a warning, never a broken PDF.
    let prepared = prepare(&data, &[], &[]).unwrap();
    assert!(prepared.warnings.iter().any(|w| w.code == "asset_missing"));
}

#[test]
fn an_svg_design_image_is_laid_out() {
    let svg = br##"<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="#C00000"/></svg>"##;
    let sha = crate::design::assets::sha256_hex(svg);
    let mut design: Value = serde_json::from_str(FREE).unwrap();
    design["firstPage"]["elements"].as_array_mut().unwrap().push(json!({
        "id": "svg", "type": "image", "name": "Image", "xMm": 20, "yMm": 230, "wMm": 40, "hMm": 20,
        "anchor": "top", "props": { "asset": sha }
    }));
    let data = with_design(ENGLISH, &design, "QUOTATION");
    let asset = PdfAsset {
        sha256: sha,
        media_type: "image/svg+xml".into(),
        data_base64: base64::engine::general_purpose::STANDARD.encode(svg),
    };
    let prepared = prepare(&data, &[], &[asset]).unwrap();
    assert!(!prepared.warnings.iter().any(|w| w.code == "asset_missing"));
    let document = compile(&prepared).unwrap();
    let mut found = Vec::new();
    for page in document.pages() {
        collect_images(&page.frame, &mut found);
    }
    assert!(!found.is_empty(), "the SVG is drawn");
}

fn collect_images(frame: &Frame, out: &mut Vec<()>) {
    for (_, item) in frame.items() {
        match item {
            FrameItem::Image(..) => out.push(()),
            FrameItem::Group(group) => collect_images(&group.frame, out),
            _ => {}
        }
    }
}
