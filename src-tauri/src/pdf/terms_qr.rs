//! Terms & Conditions QR: a link to the company's terms page, captured at finalization.
//!
//! The QR holds only the https URL stored on the finalized version (never the terms text), so it
//! stays a low QR version and prints small. The terms text and its SHA-256 are kept in the
//! immutable snapshot by the webview; this module only draws the link.
//!
//! Size: the QR, quiet zone included, is printed `SIZE_MM` wide. URLs are limited to `MAX_BYTES`
//! so the code never exceeds `MAX_VERSION` at error correction M or better, which keeps modules
//! at 0.68 mm or larger: readable by phone cameras from paper and from a PDF on a monitor at 100 %.

use qrcodegen::{QrCode, QrCodeEcc, QrSegment, Version};

use crate::error::{HostError, HostResult};

/// Longest accepted URL in bytes (ASCII). The webview enforces the same number.
pub const MAX_BYTES: usize = 60;
/// Version 4 (33 × 33 modules) holds 62 bytes at error correction M.
const MAX_VERSION: u8 = 4;
/// Quiet zone on every side, in modules (the QR specification's minimum).
pub const QUIET_MODULES: i32 = 4;
/// Printed width of the QR including its quiet zone.
pub const SIZE_MM: f64 = 28.0;

pub struct TermsQr {
    pub svg: String,
    pub size_mm: f64,
}

fn invalid(detail: &str) -> HostError {
    HostError::invalid_argument(format!("terms QR: {detail}"))
}

/// A printable terms link: https, ASCII without spaces or control characters, short enough.
pub fn check(url: &str) -> HostResult<()> {
    if !url.starts_with("https://") || url.len() <= "https://".len() {
        return Err(invalid("the terms link must start with https://"));
    }
    if url.len() > MAX_BYTES {
        return Err(invalid(&format!(
            "the terms link is longer than {MAX_BYTES} characters"
        )));
    }
    if !url.bytes().all(|byte| byte.is_ascii_graphic()) {
        return Err(invalid(
            "the terms link may not contain spaces or non-ASCII characters",
        ));
    }
    Ok(())
}

pub fn encode(url: &str) -> HostResult<QrCode> {
    check(url)?;
    QrCode::encode_segments_advanced(
        &[QrSegment::make_bytes(url.as_bytes())],
        QrCodeEcc::Medium,
        Version::MIN,
        Version::new(MAX_VERSION),
        None,
        true,
    )
    .map_err(|_| invalid("the terms link does not fit in a small QR"))
}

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

pub fn build(url: &str) -> HostResult<TermsQr> {
    let code = encode(url)?;
    Ok(TermsQr {
        svg: svg(&code),
        size_mm: SIZE_MM,
    })
}

/// The longest URL the limit allows, for tests.
#[cfg(test)]
pub(crate) fn longest_url() -> String {
    let prefix = "https://example.com/terms/";
    format!("{prefix}{}", "a".repeat(MAX_BYTES - prefix.len()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn decode(code: &QrCode) -> String {
        let size = code.size() as usize;
        let grid = rqrr::SimpleGrid::from_func(size, |x, y| code.get_module(x as i32, y as i32));
        rqrr::Grid::new(grid).decode().unwrap().1
    }

    #[test]
    fn a_link_decodes_back_exactly() {
        for url in [
            "https://teknic.example/terms/tax-invoice-v1",
            "https://e.x/t",
        ] {
            assert_eq!(decode(&encode(url).unwrap()), url);
        }
    }

    #[test]
    fn only_short_https_links_are_drawn() {
        for bad in [
            "",
            "http://teknic.example/terms",
            "https://",
            "https://teknic.example/terms v1",
            "https://teknic.example/अटी",
            "TEKNIC OS T&C v1\nDocument: INV/2030-31/001",
            "javascript:alert(1)",
        ] {
            assert!(build(bad).is_err(), "{bad:?}");
        }
        let longest = longest_url();
        assert_eq!(longest.len(), MAX_BYTES);
        let code = encode(&longest).unwrap();
        assert!(code.version().value() <= MAX_VERSION);
        assert_eq!(decode(&code), longest);
        assert!(build(&format!("{longest}a")).is_err());
    }

    #[test]
    fn modules_stay_large_and_the_output_is_deterministic() {
        let code = encode(&longest_url()).unwrap();
        let modules = f64::from(code.size() + 2 * QUIET_MODULES);
        assert!(SIZE_MM / modules >= 0.65, "{}", SIZE_MM / modules);
        assert!(code.error_correction_level() >= QrCodeEcc::Medium);
        let url = "https://teknic.example/terms/q-v1";
        assert_eq!(build(url).unwrap().svg, build(url).unwrap().svg);
    }
}
