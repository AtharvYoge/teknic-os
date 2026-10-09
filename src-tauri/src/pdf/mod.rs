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
use typst::diag::{FileError, FileResult, SourceDiagnostic};
use typst::foundations::{Bytes, Datetime, Smart};
use typst::syntax::{FileId, RootedPath, Source, VirtualPath, VirtualRoot};
use typst::text::{Font, FontBook};
use typst::utils::LazyHash;
use typst::{Library, LibraryExt, World};
use typst_layout::PagedDocument;
use typst_pdf::{PdfOptions, Timestamp};

use crate::error::{HostError, HostResult};

const TEMPLATE: &str = include_str!("../../pdf/document.typ");

/// Noto Sans (Latin) and Noto Sans Devanagari, SIL Open Font License (fonts/OFL.txt).
const FONTS: [&[u8]; 4] = [
    include_bytes!("../../fonts/NotoSans-Regular.ttf"),
    include_bytes!("../../fonts/NotoSans-Bold.ttf"),
    include_bytes!("../../fonts/NotoSansDevanagari-Regular.ttf"),
    include_bytes!("../../fonts/NotoSansDevanagari-Bold.ttf"),
];

/// Largest logo accepted (the company profile allows 512 KB).
const MAX_LOGO_BYTES: usize = 1024 * 1024;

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
    pub logo: Option<PdfLogo>,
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
    logo: Option<(FileId, Bytes)>,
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
        match &self.logo {
            Some((logo_id, bytes)) if *logo_id == id => Ok(bytes.clone()),
            _ => Err(FileError::AccessDenied),
        }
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
}

fn prepare(data: &str, logo: Option<&PdfLogo>) -> HostResult<Prepared> {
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

    let logo = match logo {
        Some(logo) => {
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(logo.data_base64.as_bytes())
                .map_err(|error| {
                    HostError::invalid_argument(format!("logo is not base64: {error}"))
                })?;
            if bytes.len() > MAX_LOGO_BYTES {
                return Err(HostError::invalid_argument("logo is too large"));
            }
            let path = format!("/logo.{}", logo_extension(&logo.media_type)?);
            object.insert("logoPath".into(), serde_json::Value::String(path.clone()));
            Some((file_id(&path), Bytes::new(bytes)))
        }
        None => {
            object.insert("logoPath".into(), serde_json::Value::Null);
            None
        }
    };

    let fonts: Vec<Font> = FONTS
        .iter()
        .flat_map(|data| Font::iter(Bytes::new(*data)))
        .collect();
    let world = DocumentWorld {
        library: LazyHash::new(Library::default()),
        book: LazyHash::new(FontBook::from_fonts(&fonts)),
        fonts,
        main: Source::new(file_id("/document.typ"), TEMPLATE.to_owned()),
        data_id: file_id("/data.json"),
        data: Bytes::new(payload.to_string().into_bytes()),
        logo,
        today: Some(timestamp),
    };
    Ok(Prepared {
        world,
        ident,
        timestamp,
    })
}

fn compile(prepared: &Prepared) -> HostResult<PagedDocument> {
    let warned = typst::compile::<PagedDocument>(&prepared.world);
    warned.output.map_err(|errors| HostError::InvalidArgument {
        message: format!("the document template failed: {}", diagnostics(&errors)),
    })
}

/// Lays out and exports one PDF. Same input, same bytes.
pub fn render(data: &str, logo: Option<&PdfLogo>) -> HostResult<Vec<u8>> {
    let prepared = prepare(data, logo)?;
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
    let bytes = render(&request.data, request.logo.as_ref())?;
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
        let prepared = prepare(data, None).unwrap();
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
        let bytes = render(ENGLISH, None).unwrap();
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
        let bytes = render(MARATHI, None).unwrap();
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
        let prepared = prepare(ENGLISH, None).unwrap();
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
        let prepared = prepare(&long, None).unwrap();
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
        let prepared = prepare(data, None).unwrap();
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
        assert_eq!(render(&data, None).unwrap(), render(&data, None).unwrap());
    }

    #[test]
    fn the_same_document_produces_identical_bytes() {
        assert_eq!(
            render(ENGLISH, None).unwrap(),
            render(ENGLISH, None).unwrap()
        );
        assert_eq!(
            render(MARATHI, None).unwrap(),
            render(MARATHI, None).unwrap()
        );
        assert_ne!(
            render(ENGLISH, None).unwrap(),
            render(MARATHI, None).unwrap()
        );
    }

    #[test]
    fn embeds_a_logo_from_the_snapshot_bytes() {
        // 1×1 transparent PNG.
        let logo = PdfLogo {
            media_type: "image/png".into(),
            data_base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==".into(),
        };
        let with_logo = render(ENGLISH, Some(&logo)).unwrap();
        assert!(with_logo.starts_with(b"%PDF-"));
        assert_ne!(with_logo, render(ENGLISH, None).unwrap());
    }

    #[test]
    fn refuses_bad_input_instead_of_guessing() {
        assert!(render("not json", None).is_err());
        assert!(render(r#"{"documentId":"x"}"#, None).is_err());
        assert!(checked_file_name("../escape.pdf").is_err());
        assert!(checked_file_name("PI_2030-31_001.pdf").is_ok());
        assert!(checked_file_name("PI.exe").is_err());
    }

    /// Writes the fixtures to $TEKNIC_PDF_OUT for a visual review: `cargo test -- --ignored`.
    #[test]
    #[ignore = "writes files for manual review"]
    fn write_fixture_pdfs_for_review() {
        let out = PathBuf::from(std::env::var("TEKNIC_PDF_OUT").expect("set TEKNIC_PDF_OUT"));
        std::fs::create_dir_all(&out).unwrap();
        std::fs::write(out.join("fixture-en.pdf"), render(ENGLISH, None).unwrap()).unwrap();
        std::fs::write(out.join("fixture-mr.pdf"), render(MARATHI, None).unwrap()).unwrap();
    }

    #[test]
    fn writes_the_pdf_atomically_under_generated() {
        let dir = tempfile::tempdir().unwrap();
        let generated = dir.path().join("generated");
        let request = PdfRequest {
            file_name: "PI_2030-31_001.pdf".into(),
            data: ENGLISH.into(),
            logo: None,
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
