//! The Terms & Conditions QR code (ARCHITECTURE.md §9.7).
//!
//! The QR holds the document's own terms, sealed with the finalized version as plain text:
//!
//! ```text
//! TEKNIC OS T&C v1
//! Document: QTN/2030-31/001
//! SHA-256: <64 lowercase hex digits of the terms below, UTF-8>
//!
//! <the terms, exactly as finalized, line breaks as \n>
//! ```
//!
//! Nothing is looked up when it is scanned, so it cannot resolve to newer terms. The host checks
//! the format and the hash before drawing, and refuses text that does not fit; it never shortens.

use qrcodegen::{QrCode, QrCodeEcc, QrSegment, Version};
use sha2::{Digest, Sha256};

use crate::error::{HostError, HostResult};

pub const FORMAT_LINE: &str = "TEKNIC OS T&C v1";
/// Version 25 (117 × 117 modules) printed at most `MAX_SIZE_MM` wide stays above 0.3 mm a module.
const MAX_VERSION: u8 = 25;
/// The whole QR text, in UTF-8 bytes: version 25 at the lowest error correction, byte mode, with
/// the UTF-8 marker. The webview checks the same number before finalizing (`TERMS_QR_MAX_BYTES`).
pub const MAX_BYTES: usize = 1272;
/// White border required around a QR code, in modules.
const QUIET_MODULES: i32 = 4;
const MODULE_MM: f64 = 0.33;
const MIN_SIZE_MM: f64 = 20.0;
const MAX_SIZE_MM: f64 = 38.0;
/// ECI assignment number for UTF-8.
const ECI_UTF8: u32 = 26;

pub struct TermsQr {
    pub svg: String,
    /// Printed width and height, quiet zone included.
    pub size_mm: f64,
}

fn invalid(detail: &str) -> HostError {
    HostError::invalid_argument(format!("terms QR: {detail}"))
}

fn sha256_hex(text: &str) -> String {
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// The text must be a version 1 terms QR whose hash matches its terms.
pub fn check(text: &str) -> HostResult<()> {
    let (header, terms) = text
        .split_once("\n\n")
        .ok_or_else(|| invalid("no blank line after the header"))?;
    let mut lines = header.split('\n');
    if lines.next() != Some(FORMAT_LINE) {
        return Err(invalid("unknown format"));
    }
    let number = lines
        .next()
        .and_then(|line| line.strip_prefix("Document: "))
        .ok_or_else(|| invalid("document number missing"))?;
    let hash = lines
        .next()
        .and_then(|line| line.strip_prefix("SHA-256: "))
        .ok_or_else(|| invalid("hash missing"))?;
    if number.is_empty() || lines.next().is_some() {
        return Err(invalid("malformed header"));
    }
    if terms.trim().is_empty() {
        return Err(invalid("no terms"));
    }
    if hash != sha256_hex(terms) {
        return Err(invalid("the hash does not match the terms"));
    }
    Ok(())
}

/// Lowest error correction that fits is raised as far as the version allows. Deterministic.
pub fn encode(text: &str) -> HostResult<QrCode> {
    if text.len() > MAX_BYTES {
        return Err(invalid(&format!(
            "{} bytes is more than the {MAX_BYTES} a printed QR can hold; use the full terms page",
            text.len()
        )));
    }
    let mut segments = Vec::with_capacity(2);
    if !text.is_ascii() {
        segments.push(QrSegment::make_eci(ECI_UTF8));
    }
    segments.push(QrSegment::make_bytes(text.as_bytes()));
    QrCode::encode_segments_advanced(
        &segments,
        QrCodeEcc::Low,
        Version::MIN,
        Version::new(MAX_VERSION),
        None,
        true,
    )
    .map_err(|_| invalid("the terms do not fit in a printed QR; use the full terms page"))
}

/// Black modules on white, quiet zone included, one path. Units are modules.
fn svg(code: &QrCode) -> String {
    let size = code.size();
    let full = size + 2 * QUIET_MODULES;
    let mut path = String::new();
    for y in 0..size {
        for x in 0..size {
            if code.get_module(x, y) {
                path.push_str(&format!(
                    "M{} {}h1v1h-1z",
                    x + QUIET_MODULES,
                    y + QUIET_MODULES
                ));
            }
        }
    }
    format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 {full} {full}\" shape-rendering=\"crispEdges\">\
<rect width=\"{full}\" height=\"{full}\" fill=\"#fff\"/><path fill=\"#000\" d=\"{path}\"/></svg>"
    )
}

pub fn build(text: &str) -> HostResult<TermsQr> {
    check(text)?;
    let code = encode(text)?;
    let modules = f64::from(code.size() + 2 * QUIET_MODULES);
    Ok(TermsQr {
        svg: svg(&code),
        size_mm: (modules * MODULE_MM).clamp(MIN_SIZE_MM, MAX_SIZE_MM),
    })
}

#[cfg(test)]
pub(crate) fn text_for(number: &str, terms: &str) -> String {
    format!(
        "{FORMAT_LINE}\nDocument: {number}\nSHA-256: {}\n\n{terms}",
        sha256_hex(terms)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Reads the modules straight back with an independent decoder.
    fn decode(code: &QrCode) -> String {
        let size = code.size() as usize;
        let grid = rqrr::SimpleGrid::from_func(size, |x, y| code.get_module(x as i32, y as i32));
        rqrr::Grid::new(grid).decode().unwrap().1
    }

    #[test]
    fn the_hash_is_sha256_of_the_terms_in_utf8() {
        assert_eq!(
            sha256_hex("abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        let text = text_for("QTN/2030-31/001", "1. Synthetic term.");
        assert!(text.starts_with("TEKNIC OS T&C v1\nDocument: QTN/2030-31/001\nSHA-256: "));
        assert!(text.ends_with("\n\n1. Synthetic term."));
        check(&text).unwrap();
    }

    #[test]
    fn checks_the_exact_text_the_webview_seals() {
        // Same literal as src/modules/documents/domain/pdf-payload.test.ts.
        let sealed = "TEKNIC OS T&C v1\nDocument: QTN/2030-31/001\nSHA-256: e58c512cc25028972989b536187fbbe34f03e149e0d22efacbe52cf202c4c76e\n\n1. Synthetic term.\n२. कृत्रिम अट.";
        check(sealed).unwrap();
        assert_eq!(
            text_for("QTN/2030-31/001", "1. Synthetic term.\n२. कृत्रिम अट."),
            sealed
        );
    }

    #[test]
    fn a_changed_term_or_header_is_refused() {
        let text = text_for("QTN/2030-31/001", "1. Synthetic term.");
        assert!(check(&text.replace("Synthetic", "Changed")).is_err());
        assert!(check(&text.replace("v1", "v2")).is_err());
        assert!(check(&text.replace("Document: ", "Doc: ")).is_err());
        assert!(check(&text_for("QTN/2030-31/001", "  ")).is_err());
        assert!(check("1. Synthetic term.").is_err());
    }

    #[test]
    fn english_and_marathi_terms_decode_back_exactly() {
        for terms in [
            "1. Synthetic term one.\n2. Synthetic term two.",
            "१. कृत्रिम अट एक.\n२. पेमेंट आगाऊ.",
        ] {
            let text = text_for("INV/2030-31/001", terms);
            let code = encode(&text).unwrap();
            assert_eq!(decode(&code), text);
        }
    }

    #[test]
    fn the_largest_accepted_text_fits_and_one_byte_more_is_refused() {
        let header = text_for("INV/2030-31/001", "x").len() - 1;
        let ascii = text_for("INV/2030-31/001", &"a".repeat(MAX_BYTES - header));
        assert_eq!(ascii.len(), MAX_BYTES);
        let code = encode(&ascii).unwrap();
        assert!(code.version().value() <= MAX_VERSION);
        assert_eq!(decode(&code), ascii);

        // Devanagari is three bytes a character, and needs the UTF-8 marker.
        let marathi_terms = "अ".repeat((MAX_BYTES - header) / 3);
        let marathi = text_for("INV/2030-31/001", &marathi_terms);
        assert!(marathi.len() <= MAX_BYTES && marathi.len() > MAX_BYTES - 3);
        assert_eq!(decode(&encode(&marathi).unwrap()), marathi);

        let over = text_for("INV/2030-31/001", &"a".repeat(MAX_BYTES - header + 1));
        let error = encode(&over).err().unwrap().to_string();
        assert!(error.contains("full terms page"), "{error}");
        assert!(build(&over).is_err());
    }

    #[test]
    fn the_printed_size_keeps_modules_readable() {
        let small = build(&text_for("QTN/2030-31/001", "1. Pay in advance.")).unwrap();
        assert!((MIN_SIZE_MM..=MAX_SIZE_MM).contains(&small.size_mm));
        let header = text_for("INV/2030-31/001", "x").len() - 1;
        let large = build(&text_for(
            "INV/2030-31/001",
            &"a".repeat(MAX_BYTES - header),
        ))
        .unwrap();
        let modules = f64::from(17 + 4 * i32::from(MAX_VERSION) + 2 * QUIET_MODULES);
        assert!(
            large.size_mm / modules >= 0.3,
            "{}",
            large.size_mm / modules
        );
        assert_eq!(
            build(&text_for("QTN/2030-31/001", "1. Pay in advance."))
                .unwrap()
                .svg,
            small.svg
        );
    }
}
