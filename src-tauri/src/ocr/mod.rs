//! Local OCR. Windows builds call Windows.Media.Ocr and macOS builds call Apple's Vision
//! framework; both ship with the operating system. Other builds report that the engine is
//! unavailable. Document text is never logged and never executed.

use serde::{Deserialize, Serialize};

pub mod isolated;
#[cfg(target_os = "macos")]
mod macos;
pub mod pdf_text;

use crate::error::{HostError, HostResult};

#[cfg(windows)]
pub const ENGINE_WINDOWS: &str = "windows-media-ocr";
#[cfg(target_os = "macos")]
pub const ENGINE_MACOS: &str = "macos-vision";
#[cfg(not(any(windows, target_os = "macos")))]
pub const ENGINE_NONE: &str = "none";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrStatus {
    pub engine: &'static str,
    pub available: bool,
}

/// One page of OCR text. `confidence` is absent when the engine does not report one.
#[derive(Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OcrPageDto {
    pub page: u32,
    pub text: String,
    pub confidence: Option<i32>,
}

/// Asks the local engine whether it can run. Failure here means "unavailable", not a crash.
pub fn probe() -> OcrStatus {
    #[cfg(windows)]
    {
        let available = std::thread::spawn(windows::engine_available)
            .join()
            .unwrap_or(false);
        OcrStatus {
            engine: ENGINE_WINDOWS,
            available,
        }
    }
    #[cfg(target_os = "macos")]
    {
        let available = std::thread::spawn(macos::engine_available)
            .join()
            .unwrap_or(false);
        OcrStatus {
            engine: ENGINE_MACOS,
            available,
        }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    OcrStatus {
        engine: ENGINE_NONE,
        available: false,
    }
}

/// Reads already-loaded bytes. The caller keeps this off the UI thread.
pub fn recognize_bytes(bytes: &[u8]) -> HostResult<Vec<OcrPageDto>> {
    #[cfg(windows)]
    {
        // An empty or unknown buffer makes the system decoder crash the process.
        // Refuse it here. Real recognition runs on a thread that initialized COM.
        if !windows::supported_input(bytes) {
            return Err(HostError::invalid_argument("ocr_failed"));
        }
        let owned = bytes.to_vec();
        match std::thread::spawn(move || windows::recognize_owned(&owned)).join() {
            Ok(result) => result,
            Err(_) => Err(HostError::unavailable("ocr_unavailable")),
        }
    }
    #[cfg(target_os = "macos")]
    {
        if !macos::supported_input(bytes) {
            return Err(HostError::invalid_argument("ocr_failed"));
        }
        let owned = bytes.to_vec();
        match std::thread::spawn(move || macos::recognize_owned(&owned)).join() {
            Ok(result) => result,
            Err(_) => Err(HostError::unavailable("ocr_unavailable")),
        }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = bytes;
        Err(HostError::unavailable("ocr_unavailable"))
    }
}

#[cfg(windows)]
mod windows {
    use windows::{
        core::HSTRING,
        Data::Pdf::{PdfDocument, PdfPage, PdfPageRenderOptions},
        Globalization::Language,
        Graphics::Imaging::{BitmapAlphaMode, BitmapDecoder, BitmapPixelFormat, SoftwareBitmap},
        Media::Ocr::OcrEngine,
        Storage::Streams::{DataWriter, InMemoryRandomAccessStream},
        Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED},
    };

    use super::OcrPageDto;
    use crate::error::{HostError, HostResult};

    const MAX_PAGES: u32 = 20;
    const MAX_CHARS: usize = 200_000;
    const RENDER_WIDTH: u32 = 1600;

    pub fn engine_available() -> bool {
        ensure_mta() && open_engine().is_ok()
    }

    /// A PDF, or a bitmap the system decoder can open. Anything else is refused
    /// before WinRT, because an empty stream has crashed the process.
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
        if !ensure_mta() {
            return Err(HostError::unavailable("ocr_unavailable"));
        }
        let engine = open_engine()?;
        if bytes.starts_with(b"%PDF") {
            recognize_pdf(&engine, bytes)
        } else {
            let text = recognize_encoded(&engine, bytes)?;
            Ok(vec![OcrPageDto {
                page: 1,
                text: cap(&text, MAX_CHARS),
                confidence: None,
            }])
        }
    }

    fn ensure_mta() -> bool {
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).is_ok() }
    }

    fn open_engine() -> HostResult<OcrEngine> {
        if let Ok(engine) = OcrEngine::TryCreateFromUserProfileLanguages() {
            return Ok(engine);
        }
        let tag = HSTRING::from("en-US");
        let language = Language::CreateLanguage(&tag)
            .map_err(|_| HostError::unavailable("ocr_unavailable"))?;
        if !OcrEngine::IsLanguageSupported(&language).unwrap_or(false) {
            return Err(HostError::unavailable("ocr_unavailable"));
        }
        OcrEngine::TryCreateFromLanguage(&language)
            .map_err(|_| HostError::unavailable("ocr_unavailable"))
    }

    fn failed() -> HostError {
        // A static code only. Decoder and OCR messages are not document text, and they are
        // still kept out of the error returned to the webview.
        HostError::invalid_argument("ocr_failed")
    }

    fn stream_from(bytes: &[u8]) -> HostResult<InMemoryRandomAccessStream> {
        let stream = InMemoryRandomAccessStream::new().map_err(|_| failed())?;
        let writer = DataWriter::CreateDataWriter(&stream).map_err(|_| failed())?;
        writer.WriteBytes(bytes).map_err(|_| failed())?;
        writer
            .StoreAsync()
            .map_err(|_| failed())?
            .join()
            .map_err(|_| failed())?;
        writer.DetachStream().map_err(|_| failed())?;
        stream.Seek(0).map_err(|_| failed())?;
        Ok(stream)
    }

    fn recognize_encoded(engine: &OcrEngine, bytes: &[u8]) -> HostResult<String> {
        let stream = stream_from(bytes)?;
        let decoder = BitmapDecoder::CreateAsync(&stream)
            .map_err(|_| failed())?
            .join()
            .map_err(|_| failed())?;
        let bitmap = decoder
            .GetSoftwareBitmapAsync()
            .map_err(|_| failed())?
            .join()
            .map_err(|_| failed())?;
        let prepared = SoftwareBitmap::ConvertWithAlpha(
            &bitmap,
            BitmapPixelFormat::Bgra8,
            BitmapAlphaMode::Ignore,
        )
        .map_err(|_| failed())?;
        let result = engine
            .RecognizeAsync(&prepared)
            .map_err(|_| failed())?
            .join()
            .map_err(|_| failed())?;
        result
            .Text()
            .map(|text| text.to_string())
            .map_err(|_| failed())
    }

    fn recognize_pdf(engine: &OcrEngine, bytes: &[u8]) -> HostResult<Vec<OcrPageDto>> {
        let stream = stream_from(bytes)?;
        let document = PdfDocument::LoadFromStreamAsync(&stream)
            .map_err(|_| failed())?
            .join()
            .map_err(|_| failed())?;
        let count = document.PageCount().map_err(|_| failed())?.min(MAX_PAGES);
        let mut pages = Vec::new();
        let mut used = 0usize;
        for index in 0..count {
            if used >= MAX_CHARS {
                break;
            }
            let page = document.GetPage(index).map_err(|_| failed())?;
            let text = cap(&recognize_pdf_page(engine, &page)?, MAX_CHARS - used);
            used += text.len();
            page.Close().ok();
            pages.push(OcrPageDto {
                page: index + 1,
                text,
                confidence: None,
            });
        }
        Ok(pages)
    }

    fn recognize_pdf_page(engine: &OcrEngine, page: &PdfPage) -> HostResult<String> {
        let output = InMemoryRandomAccessStream::new().map_err(|_| failed())?;
        let options = PdfPageRenderOptions::new().map_err(|_| failed())?;
        options
            .SetDestinationWidth(RENDER_WIDTH)
            .map_err(|_| failed())?;
        page.RenderWithOptionsToStreamAsync(&output, &options)
            .map_err(|_| failed())?
            .join()
            .map_err(|_| failed())?;
        output.Seek(0).map_err(|_| failed())?;
        let decoder = BitmapDecoder::CreateAsync(&output)
            .map_err(|_| failed())?
            .join()
            .map_err(|_| failed())?;
        let bitmap = decoder
            .GetSoftwareBitmapAsync()
            .map_err(|_| failed())?
            .join()
            .map_err(|_| failed())?;
        let prepared = SoftwareBitmap::ConvertWithAlpha(
            &bitmap,
            BitmapPixelFormat::Bgra8,
            BitmapAlphaMode::Ignore,
        )
        .map_err(|_| failed())?;
        let result = engine
            .RecognizeAsync(&prepared)
            .map_err(|_| failed())?
            .join()
            .map_err(|_| failed())?;
        result
            .Text()
            .map(|text| text.to_string())
            .map_err(|_| failed())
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
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn probe_returns_a_status_without_panicking() {
        let status = probe();
        assert!(!status.engine.is_empty());
        #[cfg(not(any(windows, target_os = "macos")))]
        {
            assert_eq!(status.engine, ENGINE_NONE);
            assert!(!status.available);
        }
        #[cfg(target_os = "macos")]
        assert_eq!(status.engine, ENGINE_MACOS);
        #[cfg(windows)]
        assert_eq!(status.engine, ENGINE_WINDOWS);
    }

    #[test]
    fn recognize_does_not_panic_on_empty_input() {
        let result = recognize_bytes(b"");
        #[cfg(not(any(windows, target_os = "macos")))]
        {
            assert!(
                matches!(result, Err(HostError::Unavailable { message }) if message == "ocr_unavailable")
            );
        }
        #[cfg(target_os = "macos")]
        assert!(result.is_err());
        #[cfg(windows)]
        {
            let _ = result;
        }
    }
}
