//! Text from PDFs that carry it, compressed (Flate) streams included, read offline with lopdf
//! (MIT licence, see docs/THIRD_PARTY.md). The app's own Typst PDFs and most exported PDFs are
//! read here, so they never reach OCR. It runs in the worker process (see `isolated`), because a
//! malformed PDF may still panic or overflow the stack inside the parser.

use super::OcrPageDto;
use crate::error::{HostError, HostResult};

/// Pages beyond this are not read; the scan keeps at most 200,000 characters anyway.
const MAX_PAGES: usize = 200;
const MAX_CHARS: usize = 200_000;

/// One entry per page that has text. An empty list means the PDF has no text layer.
pub fn extract_pages(bytes: &[u8]) -> HostResult<Vec<OcrPageDto>> {
    if !bytes.starts_with(b"%PDF") {
        return Err(HostError::invalid_argument("not_pdf"));
    }
    let document = lopdf::Document::load_mem(bytes)
        .map_err(|_| HostError::invalid_argument("pdf_unreadable"))?;
    let mut pages = Vec::new();
    let mut total = 0;
    for (index, number) in document.get_pages().keys().take(MAX_PAGES).enumerate() {
        let Ok(text) = document.extract_text(&[*number]) else {
            continue;
        };
        let text = text.trim();
        if text.is_empty() {
            continue;
        }
        let text: String = text.chars().take(MAX_CHARS.saturating_sub(total)).collect();
        total += text.chars().count();
        pages.push(OcrPageDto {
            page: u32::try_from(index + 1).unwrap_or(u32::MAX),
            text,
            confidence: None,
        });
        if total >= MAX_CHARS {
            break;
        }
    }
    Ok(pages)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ENGLISH: &str = include_str!("../../pdf/fixtures/payload-en.json");

    #[test]
    fn reads_the_text_of_a_real_typst_quotation_pdf() {
        let mut value: serde_json::Value = serde_json::from_str(ENGLISH).expect("fixture");
        value["title"] = "QUOTATION".into();
        value["number"] = "QTN/2030-31/007".into();
        let bytes = crate::pdf::render(&value.to_string(), &[]).expect("render");
        assert!(bytes.starts_with(b"%PDF-"));
        let pages = extract_pages(&bytes).expect("text");
        assert!(!pages.is_empty());
        let text: String = pages.iter().map(|page| page.text.as_str()).collect();
        for expected in ["QUOTATION", "QTN/2030-31/007", "Sample Customer", "Rupees"] {
            assert!(text.contains(expected), "missing {expected} in {text}");
        }
    }

    #[test]
    fn garbage_and_non_pdf_bytes_are_refused_without_panicking() {
        assert!(extract_pages(b"hello").is_err());
        assert!(extract_pages(b"%PDF-1.7\n%garbage").is_err());
        assert!(extract_pages(b"").is_err());
    }
}
