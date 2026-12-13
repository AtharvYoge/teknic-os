//! Deterministic PDF rendering with Typst (ARCHITECTURE.md §9.7).
//!
//! The template and fonts are compiled into the binary. The Typst world has no file system,
//! no system fonts and no clock: the only inputs are the template, the finalized document's
//! preformatted data, its logo bytes, and the bundled Noto fonts. The PDF identifier and dates come
//! from the document itself, so the same finalized version always produces the same bytes on
//! every machine. Rendering never touches the database.

use std::path::{Path, PathBuf};

use base64::Engine as _;
use serde::Deserialize;
use sha2::Digest as _;
use typst::diag::{FileError, FileResult, SourceDiagnostic};
use typst::foundations::{Bytes, Datetime, Smart};
use typst::syntax::{FileId, RootedPath, Source, VirtualPath, VirtualRoot};
use typst::text::{Font, FontBook};
use typst::utils::LazyHash;
use typst::{Library, LibraryExt, World};
use typst_layout::PagedDocument;
use typst_pdf::{PdfOptions, Timestamp};

use crate::design;
use crate::error::{HostError, HostResult};

#[cfg(test)]
mod designed_tests;
mod marks;
pub mod preview;
pub mod terms_qr;

const TEMPLATE: &str = include_str!("../../pdf/document.typ");
/// Free Document Designer designs (src/design). Classic and design-less documents use TEMPLATE.
const DESIGNED: &str = include_str!("../../pdf/designed.typ");

/// Noto Sans (Latin, with real italic faces) and Noto Sans Devanagari, SIL Open Font License
/// (fonts/OFL.txt). Devanagari has no italic: italic is never asked of it, never synthesised.
const FONTS: [&[u8]; 6] = [
    include_bytes!("../../fonts/NotoSans-Regular.ttf"),
    include_bytes!("../../fonts/NotoSans-Bold.ttf"),
    include_bytes!("../../fonts/NotoSans-Italic.ttf"),
    include_bytes!("../../fonts/NotoSans-BoldItalic.ttf"),
    include_bytes!("../../fonts/NotoSansDevanagari-Regular.ttf"),
    include_bytes!("../../fonts/NotoSansDevanagari-Bold.ttf"),
];

/// Largest logo accepted (the company profile allows 512 KB).
const MAX_LOGO_BYTES: usize = 1024 * 1024;
/// The English and the Marathi logo, at most.
const MAX_LOGOS: usize = 2;
/// Design images in one document, at most; each is capped like a logo.
const MAX_ASSETS: usize = 32;

/// An image a design uses, sent with the request and checked against its SHA-256.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfAsset {
    pub sha256: String,
    pub media_type: String,
    pub data_base64: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfLogo {
    pub media_type: String,
    pub data_base64: String,
}

/// Sent by the webview after a document is finalized. `data` is the formatted payload JSON.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfRequest {
    pub file_name: String,
    pub data: String,
    /// Printed one below the other in this order (English, then Marathi). Empty: no logo.
    #[serde(default)]
    pub logos: Vec<PdfLogo>,
    /// Images referenced by the payload's design, by content hash.
    #[serde(default)]
    pub assets: Vec<PdfAsset>,
}

fn file_id(path: &str) -> FileId {
    let vpath = VirtualPath::new(path).expect("static virtual path is valid");
    FileId::new(RootedPath::new(VirtualRoot::Project, vpath))
}

struct DocumentWorld {
    library: LazyHash<Library>,
    book: LazyHash<FontBook>,
    fonts: Vec<Font>,
    main: Source,
    data_id: FileId,
    data: Bytes,
    logos: Vec<(FileId, Bytes)>,
    today: Option<Datetime>,
}

impl World for DocumentWorld {
    fn library(&self) -> &LazyHash<Library> {
        &self.library
    }

    fn book(&self) -> &LazyHash<FontBook> {
        &self.book
    }

    fn main(&self) -> FileId {
        self.main.id()
    }

    fn source(&self, id: FileId) -> FileResult<Source> {
        if id == self.main.id() {
            Ok(self.main.clone())
        } else {
            Err(FileError::NotSource)
        }
    }

    fn file(&self, id: FileId) -> FileResult<Bytes> {
        if id == self.main.id() {
            return Ok(Bytes::from_string(self.main.clone()));
        }
        if id == self.data_id {
            return Ok(self.data.clone());
        }
        self.logos
            .iter()
            .find(|(logo_id, _)| *logo_id == id)
            .map(|(_, bytes)| bytes.clone())
            .ok_or(FileError::AccessDenied)
    }

    fn font(&self, index: usize) -> Option<Font> {
        self.fonts.get(index).cloned()
    }

    fn today(&self, _offset: Option<typst::foundations::Duration>) -> Option<Datetime> {
        self.today
    }
}

/// `2030-04-01T04:30:00.000Z` → a UTC date-time. Anything else is refused.
fn parse_instant(value: &str) -> HostResult<Datetime> {
    let invalid =
        || HostError::invalid_argument(format!("finalizedAt is not an ISO UTC instant: {value}"));
    let bytes = value.as_bytes();
    if bytes.len() < 20 || !value.ends_with('Z') {
        return Err(invalid());
    }
    let number = |range: std::ops::Range<usize>| -> HostResult<i32> {
        value
            .get(range)
            .and_then(|part| part.parse::<i32>().ok())
            .ok_or_else(invalid)
    };
    let narrow = |n: i32| u8::try_from(n).map_err(|_| invalid());
    Datetime::from_ymd_hms(
        number(0..4)?,
        narrow(number(5..7)?)?,
        narrow(number(8..10)?)?,
        narrow(number(11..13)?)?,
        narrow(number(14..16)?)?,
        narrow(number(17..19)?)?,
    )
    .ok_or_else(invalid)
}

fn logo_extension(media_type: &str) -> HostResult<&'static str> {
    match media_type {
        "image/png" => Ok("png"),
        "image/jpeg" => Ok("jpg"),
        "image/webp" => Ok("webp"),
        other => Err(HostError::invalid_argument(format!(
            "unsupported logo type {other}"
        ))),
    }
}

/// Design images may also be SVG (logos stay PNG, JPEG or WebP, as the company profile allows).
fn asset_extension(media_type: &str) -> HostResult<&'static str> {
    match media_type {
        "image/svg+xml" => Ok("svg"),
        other => logo_extension(other),
    }
}

fn diagnostics(errors: &[SourceDiagnostic]) -> String {
    errors
        .iter()
        .map(|error| error.message.to_string())
        .collect::<Vec<_>>()
        .join("; ")
}

struct Prepared {
    world: DocumentWorld,
    ident: String,
    timestamp: Datetime,
    warnings: Vec<design::Warning>,
}

fn decode(data: &str, what: &str) -> HostResult<Vec<u8>> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.as_bytes())
        .map_err(|error| HostError::invalid_argument(format!("{what} is not base64: {error}")))?;
    if bytes.len() > MAX_LOGO_BYTES {
        return Err(HostError::invalid_argument(format!("{what} is too large")));
    }
    Ok(bytes)
}

/// Validates the payload's design (if any) and picks the template. A refused design prints as
/// Classic (today's template) and the warnings say why. Returns the template source.
fn apply_design(
    object: &mut serde_json::Map<String, serde_json::Value>,
    assets: &[PdfAsset],
    files: &mut Vec<(FileId, Bytes)>,
    warnings: &mut Vec<design::Warning>,
) -> HostResult<&'static str> {
    let Some(value) = object.remove("design").filter(|v| !v.is_null()) else {
        return Ok(TEMPLATE);
    };
    let doc = object
        .get("documentType")
        .and_then(|v| v.as_str())
        .and_then(design::DocType::parse)
        .ok_or_else(|| HostError::invalid_argument("documentType is missing"))?;
    let accepted = design::accept(&value.to_string(), doc);
    warnings.extend(accepted.warnings);
    if accepted.design.base == design::Base::Classic {
        return Ok(TEMPLATE);
    }
    if assets.len() > MAX_ASSETS {
        return Err(HostError::invalid_argument("too many design images"));
    }
    let mut paths = std::collections::HashMap::new();
    for asset in assets {
        let bytes = decode(&asset.data_base64, "design image")?;
        let digest = sha2::Sha256::digest(&bytes);
        let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
        if hex != asset.sha256 {
            return Err(HostError::invalid_argument(
                "design image does not match its hash",
            ));
        }
        let path = format!("/asset-{hex}.{}", asset_extension(&asset.media_type)?);
        files.push((file_id(&path), Bytes::new(bytes)));
        paths.insert(hex, path);
    }
    let values: std::collections::HashMap<String, String> = object
        .get("placeholders")
        .and_then(|v| serde_json::from_value(v.clone()).ok())
        .unwrap_or_default();
    let known = design::validate::placeholders();
    let inputs = design::plan::Inputs {
        values: &values,
        known: &known,
        assets: &paths,
    };
    let plan = design::plan::build(&accepted.design, &inputs, warnings);
    object.insert("designPlan".into(), plan);
    Ok(DESIGNED)
}

fn prepare(data: &str, logos: &[PdfLogo], assets: &[PdfAsset]) -> HostResult<Prepared> {
    let mut payload: serde_json::Value = serde_json::from_str(data).map_err(|error| {
        HostError::invalid_argument(format!("document data is not JSON: {error}"))
    })?;
    let object = payload
        .as_object_mut()
        .ok_or_else(|| HostError::invalid_argument("document data must be an object"))?;
    let ident = object
        .get("documentId")
        .and_then(|value| value.as_str())
        .ok_or_else(|| HostError::invalid_argument("documentId is missing"))?
        .to_owned();
    let timestamp = parse_instant(
        object
            .get("finalizedAt")
            .and_then(|value| value.as_str())
            .ok_or_else(|| HostError::invalid_argument("finalizedAt is missing"))?,
    )?;

    if logos.len() > MAX_LOGOS {
        return Err(HostError::invalid_argument("at most two logos"));
    }
    let mut paths = Vec::with_capacity(logos.len());
    let mut files = Vec::with_capacity(logos.len());
    for (index, logo) in logos.iter().enumerate() {
        let bytes = decode(&logo.data_base64, "logo")?;
        let path = format!("/logo-{index}.{}", logo_extension(&logo.media_type)?);
        paths.push(serde_json::Value::String(path.clone()));
        files.push((file_id(&path), Bytes::new(bytes)));
    }
    object.insert("logoPaths".into(), serde_json::Value::Array(paths));

    // The captured terms link becomes the QR here; the payload never carries a picture of it.
    let qr_text = match object.get("termsQr") {
        None | Some(serde_json::Value::Null) => None,
        Some(value) => Some(
            value
                .get("text")
                .and_then(|text| text.as_str())
                .ok_or_else(|| HostError::invalid_argument("termsQr.text is missing"))?
                .to_owned(),
        ),
    };
    if let Some(text) = qr_text {
        let qr = terms_qr::build(&text)?;
        let path = "/terms-qr.svg";
        object.insert("termsQrPath".into(), path.into());
        object.insert("termsQrSizeMm".into(), qr.size_mm.into());
        files.push((file_id(path), Bytes::new(qr.svg.into_bytes())));
    }

    marks::validate(object.get("spiral"))?;

    let mut warnings = Vec::new();
    let template = apply_design(object, assets, &mut files, &mut warnings)?;
    for warning in &warnings {
        log::warn!("design: {warning:?}");
    }

    let fonts: Vec<Font> = FONTS
        .iter()
        .flat_map(|data| Font::iter(Bytes::new(*data)))
        .collect();
    let world = DocumentWorld {
        library: LazyHash::new(Library::default()),
        book: LazyHash::new(FontBook::from_fonts(&fonts)),
        fonts,
        main: Source::new(file_id("/document.typ"), template.to_owned()),
        data_id: file_id("/data.json"),
        data: Bytes::new(payload.to_string().into_bytes()),
        logos: files,
        today: Some(timestamp),
    };
    Ok(Prepared {
        world,
        ident,
        timestamp,
        warnings,
    })
}

fn compile(prepared: &Prepared) -> HostResult<PagedDocument> {
    let warned = typst::compile::<PagedDocument>(&prepared.world);
    warned.output.map_err(|errors| HostError::InvalidArgument {
        message: format!("the document template failed: {}", diagnostics(&errors)),
    })
}

/// A draft preview: the PDF and one PNG per page, from a single layout.
pub struct Preview {
    pub pdf: Vec<u8>,
    pub pages: Vec<Vec<u8>>,
    /// Why the design was adjusted or replaced by Classic. Empty when it printed as designed.
    pub warnings: Vec<design::Warning>,
}

/// Lays out a draft preview. Same template and fonts as `render`; the payload carries the
/// watermark. `pixel_per_pt` sizes the page images (clamped to 0.5..=4).
pub fn render_preview(
    data: &str,
    logos: &[PdfLogo],
    assets: &[PdfAsset],
    pixel_per_pt: f32,
) -> HostResult<Preview> {
    let prepared = prepare(data, logos, assets)?;
    let document = compile(&prepared)?;
    let options = PdfOptions {
        ident: Smart::Custom(prepared.ident.clone()),
        creator: Smart::Custom(Some("TEKNIC OS preview".to_owned())),
        timestamp: Some(Timestamp::new_utc(prepared.timestamp)),
        ..PdfOptions::default()
    };
    let pdf = typst_pdf::pdf(&document, &options).map_err(|errors| HostError::InvalidArgument {
        message: format!("PDF export failed: {}", diagnostics(&errors)),
    })?;
    let render = typst_render::RenderOptions {
        pixel_per_pt: typst::utils::Scalar::new(f64::from(pixel_per_pt.clamp(0.5, 4.0))),
        ..Default::default()
    };
    let mut pages = Vec::new();
    for page in document.pages() {
        let pixmap = typst_render::render(page, &render);
        pages.push(
            pixmap
                .encode_png()
                .map_err(|error| HostError::InvalidArgument {
                    message: format!("page image failed: {error}"),
                })?,
        );
    }
    Ok(Preview {
        pdf,
        pages,
        warnings: prepared.warnings,
    })
}

/// Lays out and exports one PDF. Same input, same bytes.
#[cfg(test)]
pub fn render(data: &str, logos: &[PdfLogo]) -> HostResult<Vec<u8>> {
    render_with(data, logos, &[])
}

/// `render`, with the images a design uses.
pub fn render_with(data: &str, logos: &[PdfLogo], assets: &[PdfAsset]) -> HostResult<Vec<u8>> {
    let prepared = prepare(data, logos, assets)?;
    let document = compile(&prepared)?;
    let options = PdfOptions {
        ident: Smart::Custom(prepared.ident.clone()),
        creator: Smart::Custom(Some("TEKNIC OS".to_owned())),
        timestamp: Some(Timestamp::new_utc(prepared.timestamp)),
        ..PdfOptions::default()
    };
    typst_pdf::pdf(&document, &options).map_err(|errors| HostError::InvalidArgument {
        message: format!("PDF export failed: {}", diagnostics(&errors)),
    })
}

/// A plain file name like `PI_2030-31_001.pdf`; never a path.
fn checked_file_name(name: &str) -> HostResult<&str> {
    let valid = name.len() <= 120
        && name.ends_with(".pdf")
        && !name.starts_with('.')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    if valid {
        Ok(name)
    } else {
        Err(HostError::invalid_argument("invalid PDF file name"))
    }
}

/// Writes the PDF under `generated/` through a temporary file, so a crash never leaves half a PDF.
pub fn write_generated(generated: &Path, request: &PdfRequest) -> HostResult<PathBuf> {
    let name = checked_file_name(&request.file_name)?;
    let bytes = render_with(&request.data, &request.logos, &request.assets)?;
    std::fs::create_dir_all(generated)?;
    let destination = generated.join(name);
    let partial = generated.join(format!("{name}.partial"));
    std::fs::write(&partial, &bytes)?;
    std::fs::rename(&partial, &destination)?;
    Ok(destination)
}

/// Only files that TEKNIC OS wrote under `generated/` may be opened.
pub fn checked_generated_path(generated: &Path, path: &Path) -> HostResult<PathBuf> {
    let root = generated.canonicalize()?;
    let target = path.canonicalize()?;
    if target.starts_with(&root) && target.extension().is_some_and(|ext| ext == "pdf") {
        Ok(target)
    } else {
        Err(HostError::invalid_argument(
            "only generated PDFs can be opened",
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use typst::layout::{Abs, Frame, FrameItem, Point};

    const ENGLISH: &str = include_str!("../../pdf/fixtures/payload-en.json");
    const MARATHI: &str = include_str!("../../pdf/fixtures/payload-mr.json");

    fn collect(frame: &Frame, out: &mut Vec<(String, String)>) {
        for (_, item) in frame.items() {
            match item {
                FrameItem::Group(group) => collect(&group.frame, out),
                FrameItem::Text(text) => out.push((
                    text.text.to_string(),
                    text.font.font().info().family.clone(),
                )),
                _ => {}
            }
        }
    }

    fn text_runs(data: &str) -> Vec<(String, String)> {
        let prepared = prepare(data, &[], &[]).unwrap();
        let document = compile(&prepared).unwrap();
        let mut runs = Vec::new();
        for page in document.pages() {
            collect(&page.frame, &mut runs);
        }
        runs
    }

    /// Laid-out text without whitespace; Typst places spaces as separate runs.
    fn joined(runs: &[(String, String)]) -> String {
        runs.iter()
            .flat_map(|(text, _)| text.chars())
            .filter(|c| !c.is_whitespace())
            .collect()
    }

    #[test]
    fn renders_an_english_document_with_the_stored_totals() {
        let bytes = render(ENGLISH, &[]).unwrap();
        assert!(bytes.starts_with(b"%PDF-"));
        let text = joined(&text_runs(ENGLISH));
        for expected in [
            "PROFORMAINVOICE",
            "PI/2030-31/001",
            "SampleCustomer",
            "₹10,03,000.00",
            "₹1,53,000.00",
            "₹6,03,000.00",
            "RupeesTenLakhThreeThousandOnly",
            "Authorisedsignatory",
        ] {
            assert!(text.contains(expected), "missing {expected} in {text}");
        }
    }

    #[test]
    fn renders_marathi_with_the_bundled_devanagari_font() {
        let bytes = render(MARATHI, &[]).unwrap();
        assert!(bytes.starts_with(b"%PDF-"));
        let runs = text_runs(MARATHI);
        let text = joined(&runs);
        assert!(text.contains("दहालाखतीनहजाररुपयेफक्त"), "{text}");
        assert!(text.contains("रद्द"));
        assert!(text.contains("₹10,03,000.00"));
        let devanagari: Vec<_> = runs
            .iter()
            .filter(|(text, _)| text.chars().any(|c| ('\u{0900}'..='\u{097F}').contains(&c)))
            .collect();
        assert!(!devanagari.is_empty());
        assert!(devanagari
            .iter()
            .all(|(_, family)| family == "Noto Sans Devanagari"));
    }

    #[test]
    fn lays_out_a4_with_the_template_margins_and_a_repeated_header() {
        let prepared = prepare(ENGLISH, &[], &[]).unwrap();
        let document = compile(&prepared).unwrap();
        let page = &document.pages()[0];
        assert_eq!(page.frame.size().x, Abs::mm(210.0));
        assert_eq!(page.frame.size().y, Abs::mm(297.0));

        let mut origins = Vec::new();
        text_origins(&page.frame, Point::zero(), &mut origins);
        let inset = Abs::mm(12.0);
        for origin in &origins {
            assert!(origin.x >= inset, "text left of the margin at {origin:?}");
            assert!(
                origin.x <= page.frame.size().x - inset,
                "text right of the margin at {origin:?}"
            );
            assert!(origin.y >= inset, "text above the margin at {origin:?}");
            assert!(
                origin.y <= page.frame.size().y - Abs::mm(4.0),
                "text below the page at {origin:?}"
            );
        }

        let mut value: serde_json::Value = serde_json::from_str(ENGLISH).unwrap();
        value["terms"] = serde_json::Value::Null;
        let line = value["lines"][0].clone();
        value["lines"] = serde_json::Value::Array(
            (0..40)
                .map(|index| {
                    let mut row = line.clone();
                    row["no"] = serde_json::Value::String((index + 1).to_string());
                    row["name"] = serde_json::Value::String(format!("NC Cutter {index}"));
                    row
                })
                .collect(),
        );
        let long = serde_json::to_string(&value).unwrap();
        let prepared = prepare(&long, &[], &[]).unwrap();
        let document = compile(&prepared).unwrap();
        assert!(
            document.pages().len() >= 2,
            "a long line table should break onto another page"
        );
        for page in document.pages() {
            let mut runs = Vec::new();
            collect(&page.frame, &mut runs);
            assert!(
                joined(&runs).contains("HSN/SAC"),
                "each page should repeat the line-table header"
            );
        }
    }

    fn text_origins(frame: &Frame, origin: Point, out: &mut Vec<Point>) {
        for (pos, item) in frame.items() {
            let at = Point::new(origin.x + pos.x, origin.y + pos.y);
            match item {
                FrameItem::Text(_) => out.push(at),
                FrameItem::Group(group) => text_origins(&group.frame, at, out),
                _ => {}
            }
        }
    }

    fn page_texts(data: &str) -> Vec<String> {
        let prepared = prepare(data, &[], &[]).unwrap();
        let document = compile(&prepared).unwrap();
        document
            .pages()
            .iter()
            .map(|page| {
                let mut runs = Vec::new();
                collect(&page.frame, &mut runs);
                joined(&runs)
            })
            .collect()
    }

    fn with_terms(terms: serde_json::Value) -> String {
        let mut value: serde_json::Value = serde_json::from_str(ENGLISH).unwrap();
        value["terms"] = terms;
        serde_json::to_string(&value).unwrap()
    }

    #[test]
    fn terms_start_on_their_own_page_after_the_signature() {
        let pages = page_texts(ENGLISH);
        assert_eq!(pages.len(), 2, "{pages:?}");
        assert!(pages[0].contains("Authorisedsignatory"));
        assert!(pages[0].contains("RupeesTenLakhThreeThousandOnly"));
        assert!(!pages[0].contains("Termsandconditions"));
        assert!(pages[1].starts_with("Termsandconditions1.Synthetictermone.2.Synthetictermtwo."));
        assert!(!pages[1].contains("Authorisedsignatory"));
        assert!(
            pages[1].ends_with("E.&O.E.2/2"),
            "footer on the terms page: {}",
            pages[1]
        );
    }

    #[test]
    fn no_terms_means_no_extra_page() {
        assert_eq!(page_texts(&with_terms(serde_json::Value::Null)).len(), 1);
        let marathi = page_texts(MARATHI);
        assert_eq!(marathi.len(), 1);
        assert!(marathi[0].contains("अधिकृतस्वाक्षरी"));
    }

    #[test]
    fn legal_name_line_and_signature_names_come_from_the_payload() {
        let mut value: serde_json::Value = serde_json::from_str(ENGLISH).unwrap();
        value["issuer"]["legalName"] = json!("Sample Industries Private Limited");
        value["signatory"]["forCompany"] = json!("For Sample Machines Works");
        value["signatory"]["name"] = json!("R. Sample");
        let shown = page_texts(&serde_json::to_string(&value).unwrap());
        assert!(shown[0].contains("SampleIndustriesPrivateLimited"));
        assert!(shown[0].contains("ForSampleMachinesWorks"));
        assert!(shown[0].contains("R.Sample"));
        assert!(shown[0].contains("Authorisedsignatory"));

        value["issuer"]["legalName"] = serde_json::Value::Null;
        value["signatory"]["name"] = serde_json::Value::Null;
        let hidden = page_texts(&serde_json::to_string(&value).unwrap());
        assert!(!hidden.concat().contains("PrivateLimited"));
        assert!(!hidden[0].contains("R.Sample"));
        assert!(hidden[0].contains("ForSampleMachinesWorksDirectorAuthorisedsignatory"));

        let mut marathi: serde_json::Value = serde_json::from_str(MARATHI).unwrap();
        marathi["signatory"]["forCompany"] = json!("Sample Machines Works करिता");
        marathi["signatory"]["name"] = json!("R. Sample");
        let pages = page_texts(&serde_json::to_string(&marathi).unwrap());
        assert!(pages[0].contains("SampleMachinesWorksकरिता"));
        assert!(pages[0].contains("R.Sampleअधिकृतस्वाक्षरी"));
    }

    #[test]
    fn long_terms_flow_over_several_pages_without_losing_text() {
        let text = (1..=160)
            .map(|n| format!("{n}. Synthetic condition number {n} applies to this document."))
            .collect::<Vec<_>>()
            .join("\n");
        let data = with_terms(json!({ "title": "Terms and conditions", "text": text }));
        let pages = page_texts(&data);
        assert!(
            pages.len() >= 3,
            "expected the terms to overflow: {}",
            pages.len()
        );
        assert!(pages[0].contains("Authorisedsignatory"));
        assert!(pages[1].starts_with("Termsandconditions1.Synthetic"));
        let all: String = pages[1..].concat();
        for n in [1, 80, 160] {
            assert!(
                all.contains(&format!("{n}.Syntheticconditionnumber{n}applies")),
                "term {n} is missing"
            );
        }
        let total = pages.len();
        for (index, page) in pages.iter().enumerate() {
            assert!(
                page.ends_with(&format!("{}/{total}", index + 1)),
                "page {} has no footer",
                index + 1
            );
        }
        assert_eq!(render(&data, &[]).unwrap(), render(&data, &[]).unwrap());
    }

    #[test]
    fn the_same_document_produces_identical_bytes() {
        assert_eq!(render(ENGLISH, &[]).unwrap(), render(ENGLISH, &[]).unwrap());
        assert_eq!(render(MARATHI, &[]).unwrap(), render(MARATHI, &[]).unwrap());
        assert_ne!(render(ENGLISH, &[]).unwrap(), render(MARATHI, &[]).unwrap());
    }

    #[test]
    fn embeds_a_logo_from_the_snapshot_bytes() {
        // 1×1 transparent PNG.
        let logo = PdfLogo {
            media_type: "image/png".into(),
            data_base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==".into(),
        };
        let with_logo = render(ENGLISH, std::slice::from_ref(&logo)).unwrap();
        assert!(with_logo.starts_with(b"%PDF-"));
        assert_ne!(with_logo, render(ENGLISH, &[]).unwrap());
    }

    #[test]
    fn refuses_bad_input_instead_of_guessing() {
        assert!(render("not json", &[]).is_err());
        assert!(render(r#"{"documentId":"x"}"#, &[]).is_err());
        assert!(checked_file_name("../escape.pdf").is_err());
        assert!(checked_file_name("PI_2030-31_001.pdf").is_ok());
        assert!(checked_file_name("PI.exe").is_err());
    }

    /// 80×20 px (4:1) and 20×40 px (1:2) solid PNGs.
    const WIDE: &str = "iVBORw0KGgoAAAANSUhEUgAAAFAAAAAUCAIAAACVui2AAAAAMElEQVR42u3PAQ0AAAgDoIcwjhENbQ4nGwVI9bwSYWFhYWFhYWFhYWFhYWFhYeHrFnFEX0zkLSYTAAAAAElFTkSuQmCC";
    const TALL: &str = "iVBORw0KGgoAAAANSUhEUgAAABQAAAAoCAIAAABxU02MAAAAJElEQVR42mM4ESVCNmIY1TyqeVTzqOZRzaOaRzWPah7VTC4CAP2tyO5Fab2wAAAAAElFTkSuQmCC";

    fn png(data: &str) -> PdfLogo {
        PdfLogo {
            media_type: "image/png".into(),
            data_base64: data.into(),
        }
    }

    fn with_layout(base: &str, font_scale: f64, logo_height_mm: u32) -> String {
        let mut value: serde_json::Value = serde_json::from_str(base).unwrap();
        value["layout"] = json!({ "fontScale": font_scale, "logoHeightMm": logo_height_mm });
        serde_json::to_string(&value).unwrap()
    }

    fn pages_of(data: &str, logos: &[PdfLogo]) -> Vec<Frame> {
        let prepared = prepare(data, logos, &[]).unwrap();
        let document = compile(&prepared).unwrap();
        document
            .pages()
            .iter()
            .map(|page| page.frame.clone())
            .collect()
    }

    fn images(frame: &Frame, origin: Point, out: &mut Vec<(Point, typst::layout::Size)>) {
        for (pos, item) in frame.items() {
            let at = Point::new(origin.x + pos.x, origin.y + pos.y);
            match item {
                FrameItem::Image(_, size, _) => out.push((at, *size)),
                FrameItem::Group(group) => images(&group.frame, at, out),
                _ => {}
            }
        }
    }

    /// Every text run with its origin (baseline start), width and size.
    fn text_boxes(frame: &Frame, origin: Point, out: &mut Vec<(Point, Abs, Abs, String)>) {
        for (pos, item) in frame.items() {
            let at = Point::new(origin.x + pos.x, origin.y + pos.y);
            match item {
                FrameItem::Text(text) => {
                    out.push((at, text.width(), text.size, text.text.to_string()))
                }
                FrameItem::Group(group) => text_boxes(&group.frame, at, out),
                _ => {}
            }
        }
    }

    #[test]
    fn logos_keep_their_aspect_ratio_inside_the_logo_box_without_overlapping_the_header() {
        let close = |a: f64, b: f64| (a - b).abs() < 0.05;
        for height in [10, 18, 30] {
            for (logos, ratios) in [
                (vec![png(WIDE)], vec![4.0]),
                (vec![png(TALL)], vec![0.5]),
                (vec![png(WIDE), png(TALL)], vec![4.0, 0.5]),
            ] {
                let pages = pages_of(&with_layout(ENGLISH, 1.0, height), &logos);
                let mut found = Vec::new();
                images(&pages[0], Point::zero(), &mut found);
                assert_eq!(found.len(), logos.len(), "height {height}");
                found.sort_by(|a, b| a.0.y.to_raw().total_cmp(&b.0.y.to_raw()));
                for ((_, size), ratio) in found.iter().zip(&ratios) {
                    assert!(
                        close(size.x / size.y, *ratio),
                        "aspect {:?} != {ratio}",
                        size
                    );
                    assert!(
                        size.y.to_mm() <= f64::from(height) + 0.01,
                        "taller than the box: {size:?}"
                    );
                }
                for pair in found.windows(2) {
                    assert!(
                        pair[0].0.y + pair[0].1.y <= pair[1].0.y,
                        "logos overlap: {pair:?}"
                    );
                    // Stacked: the second logo starts at the same left edge as the first.
                    assert!(
                        (pair[0].0.x - pair[1].0.x).abs() < Abs::mm(0.01),
                        "logos not left-aligned: {pair:?}"
                    );
                }
                let first = found.first().unwrap();
                assert!(first.0.x >= Abs::mm(12.9), "logo left of the margin");
                let right = found
                    .iter()
                    .map(|(at, size)| at.x + size.x)
                    .fold(Abs::zero(), Abs::max);
                assert!(
                    (right - first.0.x).to_mm() <= 70.01,
                    "logos wider than the box"
                );
                let bottom = found
                    .iter()
                    .map(|(at, size)| at.y + size.y)
                    .fold(Abs::zero(), Abs::max);
                let mut texts = Vec::new();
                text_boxes(&pages[0], Point::zero(), &mut texts);
                for (at, _, _, text) in &texts {
                    if at.y <= bottom {
                        assert!(
                            at.x >= right,
                            "{text:?} at {at:?} overlaps a logo ending at {right:?}"
                        );
                    }
                }
            }
        }
        // The configured height is used when the box allows it.
        let mut found = Vec::new();
        images(
            &pages_of(&with_layout(ENGLISH, 1.0, 30), &[png(TALL)])[0],
            Point::zero(),
            &mut found,
        );
        assert!((found[0].1.y.to_mm() - 30.0).abs() < 0.01);
        // Missing logos leave no image and no placeholder.
        let mut none = Vec::new();
        images(&pages_of(ENGLISH, &[])[0], Point::zero(), &mut none);
        assert!(none.is_empty());
        assert!(render(ENGLISH, &[png(WIDE), png(TALL), png(WIDE)]).is_err());
    }

    #[test]
    fn placed_logos_stay_where_the_owner_put_them_inside_the_logo_area() {
        let mut value: serde_json::Value = serde_json::from_str(ENGLISH).unwrap();
        value["layout"] = json!({
            "fontScale": 1.0,
            "logoHeightMm": 18,
            // The second placement asks for more than the area allows and is clamped.
            "logoPlacements": [{ "xMm": 30, "yMm": 5, "heightMm": 12 }, { "xMm": 69, "yMm": 39, "heightMm": 20 }],
        });
        let data = serde_json::to_string(&value).unwrap();
        let pages = pages_of(&data, &[png(TALL), png(WIDE)]);
        let mut found = Vec::new();
        images(&pages[0], Point::zero(), &mut found);
        assert_eq!(found.len(), 2);
        let (left, top) = (Abs::mm(13.0), Abs::mm(12.0));
        let near = |a: Abs, mm: f64| (a.to_mm() - mm).abs() < 0.1;
        let tall = found.iter().find(|(_, size)| size.x < size.y).unwrap();
        assert!(near(tall.0.x - left, 30.0), "tall x {:?}", tall.0);
        assert!(near(tall.0.y - top, 5.0), "tall y {:?}", tall.0);
        assert!(near(tall.1.y, 12.0));
        let wide = found.iter().find(|(_, size)| size.x > size.y).unwrap();
        assert!(near(wide.0.x - left, 0.0), "wide x {:?}", wide.0);
        assert!(near(wide.1.x, 70.0), "wide width {:?}", wide.1);
        for (at, size) in &found {
            assert!(at.x >= left - Abs::mm(0.05) && at.x + size.x <= left + Abs::mm(70.05));
            assert!(at.y >= top - Abs::mm(0.05) && at.y + size.y <= top + Abs::mm(40.05));
        }
        let bottom = found
            .iter()
            .map(|(at, size)| at.y + size.y)
            .fold(Abs::zero(), Abs::max);
        let mut texts = Vec::new();
        text_boxes(&pages[0], Point::zero(), &mut texts);
        for (at, _, _, text) in &texts {
            if at.y <= bottom {
                assert!(
                    at.x >= left + Abs::mm(69.9),
                    "{text:?} at {at:?} overlaps the logo area"
                );
            }
        }
        // A missing placement keeps that logo in its stacked spot.
        value["layout"]["logoPlacements"] = json!([null, { "xMm": 10, "yMm": 25, "heightMm": 10 }]);
        let pages = pages_of(
            &serde_json::to_string(&value).unwrap(),
            &[png(TALL), png(TALL)],
        );
        let mut found = Vec::new();
        images(&pages[0], Point::zero(), &mut found);
        found.sort_by(|a, b| a.0.y.to_raw().total_cmp(&b.0.y.to_raw()));
        assert!(
            near(found[0].0.x - left, 0.0)
                && near(found[0].0.y - top, 0.0)
                && near(found[0].1.y, 18.0)
        );
        assert!(near(found[1].0.x - left, 10.0) && near(found[1].0.y - top, 25.0));
    }

    #[test]
    fn the_description_scale_sizes_only_the_item_description() {
        let sizes = |scale: f64| {
            let mut value: serde_json::Value = serde_json::from_str(ENGLISH).unwrap();
            value["layout"] =
                json!({ "fontScale": 1.0, "logoHeightMm": 18, "descriptionScale": scale });
            value["lines"][0]["description"] = json!("Zqxv Zqxv");
            let pages = pages_of(&serde_json::to_string(&value).unwrap(), &[]);
            let mut texts = Vec::new();
            text_boxes(&pages[0], Point::zero(), &mut texts);
            let (described, other): (Vec<_>, Vec<_>) =
                texts.into_iter().partition(|t| t.3.contains("Zqxv"));
            let mut other: Vec<f64> = other.iter().map(|t| t.2.to_pt()).collect();
            other.sort_by(f64::total_cmp);
            (
                described.iter().map(|t| t.2.to_pt()).collect::<Vec<_>>(),
                other,
            )
        };
        let (base, base_other) = sizes(1.0);
        for scale in [0.7, 1.3] {
            let (described, other) = sizes(scale);
            assert!(!described.is_empty());
            for (size, original) in described.iter().zip(&base) {
                assert!((size - original * scale).abs() < 0.01, "{size} at {scale}");
            }
            assert_eq!(other, base_other, "other text changed at {scale}");
        }
    }

    fn spiral_document(base: &str, basic_only: bool) -> String {
        let mut value: serde_json::Value = serde_json::from_str(base).unwrap();
        let rows: Vec<serde_json::Value> = (1..=8)
            .map(|n| {
                json!({
                    "no": format!("{n}."),
                    "description": format!("Synthetic unit {n}\nMin. Dia. 75 mm\nMax. 400 mm"),
                    "type": format!("10 HP x {n} Nos AC Motor with VFD control panel\nHeavy duty gear box"),
                })
            })
            .collect();
        value["spiral"] = json!({
            "kindAttn": { "label": "Kind Attn.:", "value": "Mr. Sir" },
            "intro": "We have herewith given below our lowest Quotation as per discussion dated 15/06/2026.",
            "heading": "Only Spiral Machinery Details",
            "columns": { "no": "Sr. No.", "description": "Description", "type": "Type" },
            "rows": rows,
            "basicCost": { "label": "Total Basic cost of Spiral Machine", "value": "₹34,00,000.00" },
            "note": { "label": "Note:", "text": "Raw material in your scope.\nGoods once sold will not be taken back." },
            "basicOnly": basic_only,
        });
        serde_json::to_string(&value).unwrap()
    }

    #[test]
    fn the_machine_box_and_highlights_render_and_bad_marks_are_refused() {
        for base in [ENGLISH, MARATHI] {
            let mut value: serde_json::Value =
                serde_json::from_str(&spiral_document(base, false)).unwrap();
            value["spiral"]["machine"] = json!({ "label": "Machine:", "value": [
                { "text": "Sample Slicer ", "mark": null },
                { "text": "000", "mark": "highlight" }
            ]});
            value["spiral"]["note"]["text"] = json!([
                { "text": "Synthetic ", "mark": null },
                { "text": "note", "mark": "bold" }
            ]);
            let pages = pages_of(&value.to_string(), &[]);
            let mut texts = Vec::new();
            for page in &pages {
                text_boxes(page, Point::zero(), &mut texts);
            }
            let all: String = texts.iter().map(|t| t.3.clone()).collect();
            assert!(all.contains("Sample Slicer"), "{all}");
            assert!(all.contains("000"));
            value["spiral"]["note"]["text"] = json!([{ "text": "x", "mark": "<script>" }]);
            assert!(render(&value.to_string(), &[]).is_err());
        }
    }

    #[test]
    fn the_spiral_table_renders_inside_the_margins_without_overlap() {
        for base in [ENGLISH, MARATHI] {
            for basic_only in [false, true] {
                let pages = pages_of(&spiral_document(base, basic_only), &[]);
                let mut texts = Vec::new();
                for page in &pages {
                    let mut on_page = Vec::new();
                    text_boxes(page, Point::zero(), &mut on_page);
                    for (at, width, _, text) in &on_page {
                        assert!(at.x >= Abs::mm(12.0), "{text:?} left of the margin");
                        assert!(
                            at.x + *width <= Abs::mm(198.0),
                            "{text:?} past the right margin"
                        );
                    }
                    // No two runs on the same baseline overlap horizontally.
                    for (i, a) in on_page.iter().enumerate() {
                        for b in on_page.iter().skip(i + 1) {
                            if (a.0.y - b.0.y).abs() < Abs::pt(0.5) && a.2 < Abs::pt(72.0) {
                                let apart = a.0.x + a.1 <= b.0.x + Abs::pt(0.5)
                                    || b.0.x + b.1 <= a.0.x + Abs::pt(0.5);
                                assert!(apart, "{:?} overlaps {:?}", a.3, b.3);
                            }
                        }
                    }
                    texts.extend(on_page.into_iter().map(|t| t.3));
                }
                let all = texts.join(" ");
                assert!(all.contains("Mr. Sir"));
                assert!(all.contains("34,00,000.00"));
                assert!(all.contains("Synthetic"));
                // Basic cost only: no item table rate column and no tax summary.
                let tax_title = if base == ENGLISH { "summary" } else { "" };
                if basic_only && !tax_title.is_empty() {
                    assert!(!all.contains(tax_title), "tax summary printed: {all}");
                }
            }
        }
    }

    fn long_document(base: &str, font_scale: f64) -> String {
        let mut value: serde_json::Value =
            serde_json::from_str(&with_layout(base, font_scale, 18)).unwrap();
        let line = value["lines"][0].clone();
        value["lines"] = serde_json::Value::Array(
            (0..30)
                .map(|index| {
                    let mut row = line.clone();
                    row["no"] = json!((index + 1).to_string());
                    row["description"] =
                        json!(format!("Synthetic long description {index}: ").repeat(4));
                    row["rate"] = json!("₹99,99,99,999.00");
                    row["amount"] = json!("₹99,99,99,999.00");
                    row
                })
                .collect(),
        );
        value["terms"] = json!({
            "title": "Terms and conditions",
            "text": (1..=60).map(|n| format!("{n}. Synthetic condition {n} applies.")).collect::<Vec<_>>().join("\n"),
        });
        serde_json::to_string(&value).unwrap()
    }

    #[test]
    fn a_preview_lays_out_exactly_like_the_issued_document_apart_from_the_watermark() {
        for base in [ENGLISH, MARATHI] {
            let mut issued: serde_json::Value = serde_json::from_str(base).unwrap();
            issued["cancelled"] = serde_json::Value::Null;
            let mut marked = issued.clone();
            marked["watermark"] = "DRAFT PREVIEW".into();
            let marked = marked.to_string();
            let issued = pages_of(&issued.to_string(), &[]);
            let preview = pages_of(&marked, &[]);
            assert_eq!(issued.len(), preview.len());
            for (issued, preview) in issued.iter().zip(&preview) {
                let mut plain = Vec::new();
                text_boxes(issued, Point::zero(), &mut plain);
                let mut with_mark = Vec::new();
                text_boxes(preview, Point::zero(), &mut with_mark);
                let (mark, content): (Vec<_>, Vec<_>) = with_mark
                    .into_iter()
                    .partition(|(_, _, size, _)| size.to_pt() >= 72.0);
                assert_eq!(content.len(), plain.len(), "text runs added or lost");
                for (a, b) in content.iter().zip(&plain) {
                    assert_eq!(a, b, "text or position moved");
                }
                let mark: String = mark.iter().map(|(_, _, _, text)| text.as_str()).collect();
                assert_eq!(mark.replace(' ', ""), "DRAFTPREVIEW");
            }
        }
    }

    #[test]
    fn the_font_scale_sizes_all_text_and_long_documents_flow_inside_the_margins() {
        let mut counts = Vec::new();
        for scale in [0.85, 1.0, 1.25] {
            for base in [ENGLISH, MARATHI] {
                let data = long_document(base, scale);
                let pages = pages_of(&data, &[]);
                let width = Abs::mm(210.0);
                let mut sizes = Vec::new();
                for (index, page) in pages.iter().enumerate() {
                    let mut texts = Vec::new();
                    text_boxes(page, Point::zero(), &mut texts);
                    for (at, run_width, size, text) in &texts {
                        sizes.push(size.to_pt());
                        if size.to_pt() >= 72.0 {
                            continue; // the cancelled watermark is page art, not content
                        }
                        assert!(
                            at.x >= Abs::mm(12.0),
                            "{text:?} left of the margin on page {index}"
                        );
                        assert!(
                            at.x + *run_width <= width - Abs::mm(12.0),
                            "{text:?} past the right margin on page {index} at {scale}"
                        );
                        assert!(
                            at.y <= Abs::mm(297.0) - Abs::mm(4.0),
                            "{text:?} below the page"
                        );
                    }
                }
                let has = |pt: f64| sizes.iter().any(|size| (size - pt * scale).abs() < 0.01);
                assert!(
                    has(8.5) && has(7.5) && has(14.0) && has(13.0) && has(10.0) && has(7.0),
                    "sizes at {scale}: {sizes:?}"
                );
                let texts = page_texts(&data);
                let total = texts.len();
                for (index, page) in texts.iter().enumerate() {
                    assert!(
                        page.ends_with(&format!("{}/{total}", index + 1)),
                        "footer on page {}",
                        index + 1
                    );
                }
                let all = texts.concat();
                assert!(all.contains("60.Syntheticcondition60applies."));
                assert!(all.contains("Syntheticlongdescription29"));
                if base == ENGLISH {
                    counts.push(total);
                }
                assert_eq!(render(&data, &[]).unwrap(), render(&data, &[]).unwrap());
            }
        }
        assert!(
            counts[0] <= counts[1] && counts[1] < counts[2],
            "larger text should take more pages: {counts:?}"
        );
        let marathi = text_runs(&with_layout(MARATHI, 0.85, 18));
        assert!(marathi
            .iter()
            .filter(|(text, _)| text.chars().any(|c| ('\u{0900}'..='\u{097F}').contains(&c)))
            .all(|(_, family)| family == "Noto Sans Devanagari"));
    }

    #[test]
    fn a_payload_without_a_layout_keeps_the_original_sizes() {
        let mut value: serde_json::Value = serde_json::from_str(ENGLISH).unwrap();
        value.as_object_mut().unwrap().remove("layout");
        let old = serde_json::to_string(&value).unwrap();
        assert_eq!(
            render(&old, &[]).unwrap(),
            render(&with_layout(ENGLISH, 1.0, 18), &[]).unwrap()
        );
    }

    /// Replaces the totals and the first line's amount with values that appear nowhere else.
    fn with_totals(base: &str, rows: &[(&str, &str, bool)], line_amount: Option<&str>) -> String {
        let mut value: serde_json::Value = serde_json::from_str(base).unwrap();
        value["totals"] = rows
            .iter()
            .map(|(label, amount, strong)| json!({ "label": label, "value": amount, "strong": strong }))
            .collect();
        if let Some(amount) = line_amount {
            value["lines"][0]["amount"] = json!(amount);
        }
        serde_json::to_string(&value).unwrap()
    }

    /// (page, left x, right x, baseline y) of the single text run ending with `text`.
    fn run_ending_with(pages: &[Frame], text: &str) -> (usize, f64, f64, f64) {
        let mut found = Vec::new();
        for (index, page) in pages.iter().enumerate() {
            let mut runs = Vec::new();
            text_boxes(page, Point::zero(), &mut runs);
            for (at, width, _, run) in runs {
                if run.ends_with(text) {
                    found.push((index, at.x.to_pt(), (at.x + width).to_pt(), at.y.to_pt()));
                }
            }
        }
        assert_eq!(found.len(), 1, "{text}: {found:?}");
        found[0]
    }

    /// Leftmost text run in the same row (within 3 pt of the baseline: Devanagari sits lower in
    /// a top-aligned cell), left of `before`.
    fn row_label_left(pages: &[Frame], page: usize, y: f64, before: f64, label: &str) -> f64 {
        let mut runs = Vec::new();
        text_boxes(&pages[page], Point::zero(), &mut runs);
        runs.iter()
            .filter(|(at, _, _, run)| {
                (at.y.to_pt() - y).abs() < 3.0
                    && at.x.to_pt() < before
                    && !run.trim().is_empty()
                    && label.contains(run.trim())
            })
            .map(|(at, _, _, _)| at.x.to_pt())
            .fold(f64::INFINITY, f64::min)
    }

    #[test]
    fn every_total_ends_on_the_amount_column_edge_at_every_text_size() {
        // A4 width minus the 13 mm margin and the 4 pt cell inset: where the item amounts end.
        let edge = Abs::mm(210.0 - 13.0).to_pt() - 4.0;
        let intra: &[(&str, &str, bool)] = &[
            ("Total", "₹12,34,567.01", false),
            ("Discount", "₹1,234.02", false),
            ("Taxable value", "₹12,33,333.03", false),
            ("CGST", "₹1,11,000.04", false),
            ("SGST", "₹1,11,000.05", false),
            ("Round-off", "₹0.06", false),
            ("Grand total", "₹14,55,333.07", true),
            ("Advance received", "₹5,00,000.08", false),
            ("Balance payable", "₹9,55,333.09", true),
        ];
        let inter: &[(&str, &str, bool)] = &[
            ("Total", "₹7.11", false),
            ("Taxable value", "₹7.12", false),
            ("IGST", "₹1.13", false),
            ("Grand total", "₹8.14", true),
        ];
        let large: &[(&str, &str, bool)] = &[
            ("Total", "₹99,99,99,99,999.21", false),
            ("Taxable value", "₹99,99,99,99,999.22", false),
            ("IGST", "₹17,99,99,99,999.23", false),
            ("Grand total", "₹1,17,99,99,99,998.24", true),
        ];
        let marathi: &[(&str, &str, bool)] = &[
            ("एकूण", "₹12,34,567.31", false),
            ("करपात्र मूल्य", "₹12,34,567.32", false),
            ("सीजीएसटी", "₹1,11,111.33", false),
            ("एसजीएसटी", "₹1,11,111.34", false),
            ("एकूण रक्कम", "₹14,56,789.35", true),
        ];
        for scale in [0.85, 1.0, 1.25] {
            for (base, rows) in [
                (ENGLISH, intra),
                (ENGLISH, inter),
                (ENGLISH, large),
                (MARATHI, marathi),
                (MARATHI, intra),
            ] {
                for long in [false, true] {
                    let (data, line_amount) = if long {
                        (long_document(base, scale), "₹99,99,99,999.00")
                    } else {
                        (with_layout(base, scale, 18), "₹4,44,444.44")
                    };
                    let data = with_totals(&data, rows, (!long).then_some(line_amount));
                    let pages = pages_of(&data, &[]);
                    let context = format!("scale {scale}, long {long}, first {}", rows[0].1);
                    if long {
                        assert!(pages.len() > 2, "{context}: totals after a page break");
                    } else {
                        let (_, _, right, _) = run_ending_with(&pages, &line_amount[3..]);
                        assert!(
                            (right - edge).abs() < 0.1,
                            "{context}: line amount at {right}"
                        );
                    }

                    let mut lefts = Vec::new();
                    let mut last_y = None;
                    for (label, amount, _) in rows {
                        let (page, left, right, y) = run_ending_with(&pages, &amount[3..]);
                        assert!(
                            (right - edge).abs() < 0.1,
                            "{context}: {label} {amount} ends at {right}, not {edge}"
                        );
                        let label_left = row_label_left(&pages, page, y, left, label);
                        assert!(label_left.is_finite(), "{context}: no label for {label}");
                        assert!(
                            label_left < left - 4.0,
                            "{context}: {label} overlaps its amount"
                        );
                        lefts.push(label_left);
                        if let Some((previous_page, previous_y)) = last_y {
                            assert!(
                                (page, y) > (previous_page, previous_y),
                                "{context}: row order"
                            );
                        }
                        last_y = Some((page, y));
                    }
                    let first = lefts[0];
                    assert!(
                        lefts.iter().all(|left| (left - first).abs() < 0.1),
                        "{context}: labels share one left edge: {lefts:?}"
                    );
                }
            }
        }
    }

    #[test]
    fn bank_details_sit_between_the_summary_and_the_signature_and_are_never_split() {
        let page = &page_texts(ENGLISH)[0];
        let bank = page.find("Bankdetails").expect("bank block");
        assert!(page.find("RupeesOneLakhFiftyThreeThousandOnly").unwrap() < bank);
        assert!(bank < page.find("Jurisdiction").unwrap());
        assert!(bank < page.find("ForSampleIndustries").unwrap());

        let mut value: serde_json::Value = serde_json::from_str(ENGLISH).unwrap();
        value["bank"] = serde_json::Value::Null;
        let hidden = serde_json::to_string(&value).unwrap();
        let pages = page_texts(&hidden);
        assert!(!pages.concat().contains("Bankdetails"));
        assert!(!pages.concat().contains("SYNTHETIC"));
        assert_eq!(
            pages.len(),
            page_texts(ENGLISH).len(),
            "hiding the bank adds no page"
        );

        let line = value["lines"][0].clone();
        let mut value: serde_json::Value = serde_json::from_str(ENGLISH).unwrap();
        value["terms"] = serde_json::Value::Null;
        for count in 1..=24 {
            value["lines"] = serde_json::Value::Array(vec![line.clone(); count]);
            let pages = page_texts(&serde_json::to_string(&value).unwrap());
            let title = pages
                .iter()
                .position(|p| p.contains("Bankdetails"))
                .unwrap();
            let last = pages
                .iter()
                .position(|p| p.contains("IFSCSYNTHETIC"))
                .unwrap();
            assert_eq!(
                title, last,
                "bank block split across pages with {count} lines"
            );
            let signature = pages
                .iter()
                .position(|p| p.contains("Authorisedsignatory"))
                .unwrap();
            assert!(signature >= title);
        }
    }

    const QR_ABOVE: &str = "Scan the QR";
    const QR_BELOW: &str = "For T&C*";

    /// QR mode: no terms page, the captured terms link in `termsQr`.
    fn with_qr(base: &str, url: &str) -> (String, String) {
        let mut value: serde_json::Value = serde_json::from_str(base).unwrap();
        let text = url.to_owned();
        value["terms"] = serde_json::Value::Null;
        value["termsQr"] = json!({ "text": text, "above": QR_ABOVE, "below": QR_BELOW });
        (serde_json::to_string(&value).unwrap(), text)
    }

    fn without_terms(data: &str) -> String {
        let mut value: serde_json::Value = serde_json::from_str(data).unwrap();
        value["terms"] = serde_json::Value::Null;
        value["termsQr"] = serde_json::Value::Null;
        serde_json::to_string(&value).unwrap()
    }

    /// Decodes every QR code printed on the page, from a 4 px/pt raster of the rendered page.
    fn scan(page: &typst_layout::Page) -> Vec<String> {
        let options = typst_render::RenderOptions {
            pixel_per_pt: typst::utils::Scalar::new(4.0),
            ..Default::default()
        };
        let pixmap = typst_render::render(page, &options);
        let (width, height) = (pixmap.width() as usize, pixmap.height() as usize);
        let mut image = rqrr::PreparedImage::prepare_from_greyscale(width, height, |x, y| {
            let pixel = pixmap.pixel(x as u32, y as u32).unwrap();
            // Premultiplied colour over a white sheet.
            (u16::from(pixel.red()) + 255 - u16::from(pixel.alpha())).min(255) as u8
        });
        image
            .detect_grids()
            .into_iter()
            .map(|grid| grid.decode().unwrap().1)
            .collect()
    }

    const PAGE_W_MM: f64 = 210.0;
    const PAGE_H_MM: f64 = 297.0;

    /// Checks one QR-mode render and returns its page count.
    fn assert_qr_layout(data: &str, text: &str, what: &str) -> usize {
        let prepared = prepare(data, &[], &[]).unwrap();
        let document = compile(&prepared).unwrap();
        let pages = document.pages();
        let joined_all: String = pages
            .iter()
            .map(|page| {
                let mut runs = Vec::new();
                collect(&page.frame, &mut runs);
                joined(&runs)
            })
            .collect();
        assert!(
            !joined_all.contains("Termsandconditions"),
            "{what}: a terms page"
        );

        let mut found = Vec::new();
        for (index, page) in pages.iter().enumerate() {
            let mut on_page = Vec::new();
            images(&page.frame, Point::zero(), &mut on_page);
            found.extend(on_page.into_iter().map(|(at, size)| (index, at, size)));
        }
        assert_eq!(found.len(), 1, "{what}: one QR image");
        let (page, at, size) = found[0];
        assert_eq!(page, pages.len() - 1, "{what}: QR not on the last page");
        assert!(
            (size.x - size.y).abs() < Abs::pt(0.01),
            "{what}: not square"
        );
        let (left, top) = (at.x.to_mm(), at.y.to_mm());
        let (right, bottom) = (left + size.x.to_mm(), top + size.y.to_mm());
        assert!(
            left >= 13.0 && top >= 12.0,
            "{what}: QR outside the margins at {at:?}"
        );
        assert!(
            right <= PAGE_W_MM - 13.0 + 0.01,
            "{what}: QR past the right margin ({right})"
        );
        // Right-aligned: the border (0.8 pt, outside the image) ends on the right margin.
        assert!(
            (PAGE_W_MM - 13.0 - right - Abs::pt(0.8).to_mm()).abs() < 0.05,
            "{what}: QR not at the right edge ({right})"
        );

        let mut texts = Vec::new();
        text_boxes(&pages[page].frame, Point::zero(), &mut texts);
        let footer_top = PAGE_H_MM - 15.0;
        let label = |needle: &str| {
            texts
                .iter()
                .find(|(_, _, _, run)| run.contains(needle))
                .unwrap_or_else(|| panic!("{what}: label {needle:?} missing"))
                .clone()
        };
        let (above, above_w, above_size, _) = label("Scan");
        let (below, below_w, below_size, _) = label("T&C*");
        assert!(
            above.y.to_mm() < top,
            "{what}: \"Scan the QR\" is not above the QR"
        );
        assert!(
            below.y.to_mm() - below_size.to_mm() > bottom,
            "{what}: \"For T&C*\" is not below the QR"
        );
        assert!(
            below.y.to_mm() <= footer_top,
            "{what}: label in the bottom margin"
        );
        for (at, width) in [(above, above_w), (below, below_w)] {
            assert!(
                at.x.to_mm() >= left - 10.0 && (at.x + width).to_mm() <= PAGE_W_MM - 13.0 + 0.01
            );
        }
        // Nothing else of the document is beside or under the QR block: all other text on the page
        // ends above the "Scan the QR" label, and the footer stays in the bottom margin.
        let block_top = above.y.to_mm() - above_size.to_mm();
        let label_words = ["Scan", "the", "QR", "For", "T&C*", QR_ABOVE, QR_BELOW];
        for (at, _, _, run) in &texts {
            let y = at.y.to_mm();
            if label_words.contains(&run.trim())
                && at.x.to_mm() >= left - 10.0
                && y >= block_top - 0.5
            {
                continue;
            }
            assert!(
                y < block_top || y > footer_top,
                "{what}: {run:?} at {y:.1} mm overlaps the QR block starting at {block_top:.1} mm"
            );
        }
        // The signature comes first, on this page or an earlier one.
        let signed = pages.iter().take(page + 1).any(|p| {
            let mut runs = Vec::new();
            collect(&p.frame, &mut runs);
            joined(&runs).contains("Authorisedsignatory") || joined(&runs).contains("अधिकृतस्वाक्षरी")
        });
        assert!(signed, "{what}: QR before the signature");

        assert_eq!(scan(&pages[page]), vec![text.to_owned()], "{what}: scan");
        pages.len()
    }

    const URL_QTN: &str = "https://teknic.example/terms/quotation-v1";

    #[test]
    fn qr_mode_puts_the_scannable_terms_link_at_the_bottom_right_of_the_last_page() {
        for scale in [0.85, 1.0, 1.25] {
            for base in [ENGLISH, MARATHI] {
                for (shape, document) in [
                    ("short", with_layout(base, scale, 18)),
                    ("long", long_document(base, scale)),
                ] {
                    let what = format!("{shape} {scale} {}", &base[..40]);
                    let (data, text) = with_qr(&document, URL_QTN);
                    let qr_pages = assert_qr_layout(&data, &text, &what);
                    let plain_pages = page_texts(&without_terms(&data)).len();
                    assert!(
                        qr_pages == plain_pages || qr_pages == plain_pages + 1,
                        "{what}: {qr_pages} pages with the QR, {plain_pages} without"
                    );
                    if shape == "short" {
                        assert_eq!(
                            qr_pages, plain_pages,
                            "{what}: the QR fits under the signature"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn the_qr_moves_whole_to_the_next_page_when_the_signature_fills_the_page() {
        let mut value: serde_json::Value = serde_json::from_str(ENGLISH).unwrap();
        let line = value["lines"][0].clone();
        let mut moved = false;
        for count in 1..=26 {
            value["lines"] = serde_json::Value::Array(vec![line.clone(); count]);
            let (data, text) = with_qr(&serde_json::to_string(&value).unwrap(), URL_QTN);
            let qr_pages = assert_qr_layout(&data, &text, &format!("{count} lines"));
            let plain_pages = page_texts(&without_terms(&data)).len();
            moved |= qr_pages == plain_pages + 1;
        }
        assert!(
            moved,
            "no item count pushed the QR to a new page; the test lost its edge case"
        );
    }

    #[test]
    fn the_longest_link_prints_compact_inside_the_margins_at_the_largest_text_size() {
        let url = terms_qr::longest_url();
        let (data, text) = with_qr(&long_document(MARATHI, 1.25), &url);
        assert_qr_layout(&data, &text, "longest");
    }

    #[test]
    fn a_qr_that_is_not_a_short_https_link_is_refused() {
        for bad in [
            "http://teknic.example/terms".to_owned(),
            format!("{}a", terms_qr::longest_url()),
            "TEKNIC OS T&C v1\nDocument: PI/2030-31/001\nSHA-256: 00\n\n1. Term.".to_owned(),
        ] {
            let (data, _) = with_qr(ENGLISH, &bad);
            assert!(render(&data, &[]).is_err(), "{bad}");
        }
        let (data, _) = with_qr(ENGLISH, URL_QTN);
        let mut value: serde_json::Value = serde_json::from_str(&data).unwrap();
        value["termsQr"] = json!({ "above": QR_ABOVE, "below": QR_BELOW });
        assert!(render(&value.to_string(), &[]).is_err());
    }

    #[test]
    fn the_same_qr_document_renders_to_identical_bytes() {
        let (data, _) = with_qr(MARATHI, URL_QTN);
        assert_eq!(render(&data, &[]).unwrap(), render(&data, &[]).unwrap());
    }

    #[test]
    fn trash_cleanup_recognises_rendered_pdfs_by_their_number() {
        use crate::filesystem::trash_files::is_document_pdf;
        let dir = tempfile::tempdir().unwrap();
        for (data, number, other) in [
            (ENGLISH, "PI/2030-31/001", "PI/2030-31/002"),
            (MARATHI, "INV/2030-31/001", "INV/2030-31/01"),
        ] {
            let path = dir.path().join("rendered.pdf");
            std::fs::write(&path, render(data, &[]).unwrap()).unwrap();
            assert!(is_document_pdf(&path, number).unwrap(), "{number}");
            assert!(!is_document_pdf(&path, other).unwrap(), "{other}");
        }
    }

    /// Writes the fixtures to $TEKNIC_PDF_OUT for a visual review: `cargo test -- --ignored`.
    #[test]
    #[ignore = "writes files for manual review"]
    fn write_fixture_pdfs_for_review() {
        let out = PathBuf::from(std::env::var("TEKNIC_PDF_OUT").expect("set TEKNIC_PDF_OUT"));
        std::fs::create_dir_all(&out).unwrap();
        std::fs::write(out.join("fixture-en.pdf"), render(ENGLISH, &[]).unwrap()).unwrap();
        std::fs::write(out.join("fixture-mr.pdf"), render(MARATHI, &[]).unwrap()).unwrap();
        let (qr_en, _) = with_qr(ENGLISH, URL_QTN);
        std::fs::write(out.join("fixture-en-qr.pdf"), render(&qr_en, &[]).unwrap()).unwrap();
        let (qr_mr, _) = with_qr(&long_document(MARATHI, 1.25), &terms_qr::longest_url());
        std::fs::write(
            out.join("fixture-mr-qr-long.pdf"),
            render(&qr_mr, &[]).unwrap(),
        )
        .unwrap();
    }

    #[test]
    fn writes_the_pdf_atomically_under_generated() {
        let dir = tempfile::tempdir().unwrap();
        let generated = dir.path().join("generated");
        let request = PdfRequest {
            file_name: "PI_2030-31_001.pdf".into(),
            data: ENGLISH.into(),
            logos: Vec::new(),
            assets: Vec::new(),
        };
        let path = write_generated(&generated, &request).unwrap();
        assert_eq!(path, generated.join("PI_2030-31_001.pdf"));
        assert!(std::fs::read(&path).unwrap().starts_with(b"%PDF-"));
        assert!(!generated.join("PI_2030-31_001.pdf.partial").exists());
        assert!(checked_generated_path(&generated, &path).is_ok());
        let outside = dir.path().join("outside.pdf");
        std::fs::write(&outside, b"%PDF-").unwrap();
        assert!(checked_generated_path(&generated, &outside).is_err());
    }
}
