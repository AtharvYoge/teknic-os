//! macOS OCR with Apple's Vision framework (`VNRecognizeTextRequest`), which ships with macOS.
//! Scanned PDFs are first drawn page by page with Core Graphics. This code runs only inside the
//! isolated worker process (see `isolated`), so a crash in a system decoder fails one file only.

use std::ffi::c_void;
use std::ptr;

use objc2::rc::Retained;
use objc2::AnyThread;
use objc2_core_foundation::{CFData, CGPoint, CGRect, CGSize};
use objc2_core_graphics::{
    CGBitmapContextCreate, CGBitmapContextCreateImage, CGColorSpace, CGContext, CGDataProvider,
    CGImage, CGImageAlphaInfo, CGPDFBox, CGPDFDocument, CGPDFPage,
};
use objc2_foundation::{NSArray, NSData, NSDictionary};
use objc2_vision::{
    VNImageRequestHandler, VNRecognizeTextRequest, VNRequest, VNRequestTextRecognitionLevel,
};

use super::OcrPageDto;
use crate::error::{HostError, HostResult};

const MAX_PAGES: usize = 20;
const MAX_CHARS: usize = 200_000;
const RENDER_WIDTH: f64 = 1600.0;
const MAX_RENDER_HEIGHT: f64 = 6000.0;

fn failed() -> HostError {
    // A static code only; decoder messages stay out of the error returned to the webview.
    HostError::invalid_argument("ocr_failed")
}

/// Vision is part of macOS 10.15 and later, which the bundle requires.
pub fn engine_available() -> bool {
    let request = VNRecognizeTextRequest::new();
    drop(request);
    true
}

/// A PDF, or an image format Core Image can open. Anything else is refused before the framework.
pub fn supported_input(bytes: &[u8]) -> bool {
    if bytes.len() < 8 {
        return false;
    }
    bytes.starts_with(b"%PDF")
        || bytes.starts_with(&[0x89, b'P', b'N', b'G'])
        || bytes.starts_with(&[0xFF, 0xD8, 0xFF])
        || bytes.starts_with(b"BM")
        || bytes.starts_with(b"II*\0")
        || bytes.starts_with(b"MM\0*")
}

pub fn recognize_owned(bytes: &[u8]) -> HostResult<Vec<OcrPageDto>> {
    if bytes.starts_with(b"%PDF") {
        return recognize_pdf(bytes);
    }
    let data = NSData::with_bytes(bytes);
    let options = NSDictionary::new();
    let handler = VNImageRequestHandler::initWithData_options(
        VNImageRequestHandler::alloc(),
        &data,
        &options,
    );
    let text = recognize_with(&handler)?;
    Ok(vec![OcrPageDto {
        page: 1,
        text: cap(&text, MAX_CHARS),
        confidence: None,
    }])
}

fn recognize_with(handler: &VNImageRequestHandler) -> HostResult<String> {
    let request = VNRecognizeTextRequest::new();
    request.setRecognitionLevel(VNRequestTextRecognitionLevel::Accurate);
    request.setUsesLanguageCorrection(true);
    let as_request: Retained<VNRequest> =
        Retained::into_super(Retained::into_super(request.clone()));
    let requests = NSArray::from_retained_slice(&[as_request]);
    handler
        .performRequests_error(&requests)
        .map_err(|_| failed())?;
    let mut lines = Vec::new();
    if let Some(results) = request.results() {
        for observation in results.iter() {
            let candidates = observation.topCandidates(1);
            if let Some(best) = candidates.firstObject() {
                lines.push(best.string().to_string());
            }
        }
    }
    Ok(lines.join("\n"))
}

fn recognize_pdf(bytes: &[u8]) -> HostResult<Vec<OcrPageDto>> {
    let data = CFData::from_bytes(bytes);
    let provider = CGDataProvider::with_cf_data(Some(&data)).ok_or_else(failed)?;
    let document = CGPDFDocument::with_provider(Some(&provider)).ok_or_else(failed)?;
    let count = CGPDFDocument::number_of_pages(Some(&document)).min(MAX_PAGES);
    let mut pages = Vec::new();
    let mut used = 0usize;
    for number in 1..=count {
        if used >= MAX_CHARS {
            break;
        }
        let page = CGPDFDocument::page(Some(&document), number).ok_or_else(failed)?;
        let image = render_page(&page)?;
        let options = NSDictionary::new();
        // SAFETY: an empty options dictionary is valid for any image.
        let handler = unsafe {
            VNImageRequestHandler::initWithCGImage_options(
                VNImageRequestHandler::alloc(),
                &image,
                &options,
            )
        };
        let text = cap(&recognize_with(&handler)?, MAX_CHARS - used);
        used += text.len();
        pages.push(OcrPageDto {
            page: number as u32,
            text,
            confidence: None,
        });
    }
    Ok(pages)
}

fn render_page(page: &CGPDFPage) -> HostResult<objc2_core_foundation::CFRetained<CGImage>> {
    let media = CGPDFPage::box_rect(Some(page), CGPDFBox::MediaBox);
    if !(media.size.width > 0.0 && media.size.height > 0.0) {
        return Err(failed());
    }
    let scale = RENDER_WIDTH / media.size.width;
    let width = RENDER_WIDTH as usize;
    let height = (media.size.height * scale).clamp(1.0, MAX_RENDER_HEIGHT) as usize;
    let space = CGColorSpace::new_device_rgb().ok_or_else(failed)?;
    // SAFETY: a null data pointer asks Core Graphics to allocate and own the pixel buffer.
    let context = unsafe {
        CGBitmapContextCreate(
            ptr::null_mut::<c_void>(),
            width,
            height,
            8,
            0,
            Some(&space),
            CGImageAlphaInfo::NoneSkipLast.0,
        )
    }
    .ok_or_else(failed)?;
    let whole = CGRect::new(
        CGPoint::new(0.0, 0.0),
        CGSize::new(width as f64, height as f64),
    );
    CGContext::set_rgb_fill_color(Some(&context), 1.0, 1.0, 1.0, 1.0);
    CGContext::fill_rect(Some(&context), whole);
    CGContext::scale_ctm(Some(&context), scale, scale);
    CGContext::translate_ctm(Some(&context), -media.origin.x, -media.origin.y);
    CGContext::draw_pdf_page(Some(&context), Some(page));
    CGBitmapContextCreateImage(Some(&context)).ok_or_else(failed)
}

fn cap(text: &str, remaining: usize) -> String {
    if text.len() <= remaining {
        return text.to_string();
    }
    let mut end = remaining;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    const ENGLISH: &str = include_str!("../../pdf/fixtures/payload-en.json");

    fn quotation_pdf() -> Vec<u8> {
        let mut value: serde_json::Value = serde_json::from_str(ENGLISH).expect("fixture");
        value["title"] = "QUOTATION".into();
        value["number"] = "QTN/2030-31/007".into();
        crate::pdf::render(&value.to_string(), &[]).expect("render")
    }

    fn text_of(pages: &[OcrPageDto]) -> String {
        pages
            .iter()
            .map(|page| page.text.as_str())
            .collect::<Vec<_>>()
            .join("\n")
    }

    #[test]
    fn vision_reads_a_rendered_pdf() {
        assert!(engine_available());
        let pages = recognize_owned(&quotation_pdf()).expect("ocr");
        let text = text_of(&pages);
        for expected in ["QUOTATION", "Sample Customer"] {
            assert!(text.contains(expected), "missing {expected} in {text}");
        }
    }

    #[test]
    fn vision_reads_a_png_with_text_drawn_on_it() {
        let dir = tempfile::tempdir().unwrap();
        let pdf = dir.path().join("q.pdf");
        let png = dir.path().join("q.png");
        std::fs::write(&pdf, quotation_pdf()).unwrap();
        let status = std::process::Command::new("/usr/bin/sips")
            .args(["-s", "format", "png", "-Z", "1800"])
            .arg(&pdf)
            .arg("--out")
            .arg(&png)
            .output()
            .expect("sips");
        assert!(status.status.success());
        let bytes = std::fs::read(&png).unwrap();
        assert!(supported_input(&bytes));
        let text = text_of(&recognize_owned(&bytes).expect("ocr"));
        // sips leaves the page background transparent, so assert on body text Vision reads.
        for expected in ["BILL TO", "Account number"] {
            assert!(text.contains(expected), "missing {expected} in {text}");
        }
    }

    #[test]
    fn garbage_is_refused_without_panicking() {
        assert!(recognize_owned(b"not an image").is_err());
    }
}
