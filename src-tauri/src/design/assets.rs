//! Images for designs: a file dropped from the desktop, and image bytes about to be stored as a
//! design asset. Both are capped like a company logo and must carry the signature of their type.

use std::fs;
use std::io::Read;
use std::path::Path;

use base64::Engine;
use serde::Serialize;
use sha2::Digest;

use crate::error::{HostError, HostResult};

/// Same ceiling as a company logo, and as the `design_assets.bytes` CHECK in migration 0021.
pub const MAX_ASSET_BYTES: usize = 512 * 1024;

/// Kinds of images the designer accepts, by media type.
pub const MEDIA_TYPES: &[&str] = &["image/png", "image/jpeg", "image/webp", "image/svg+xml"];

/// Why an image was refused. The webview maps each code to a message in either language.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Problem {
    /// Not a PNG, JPEG, WebP or SVG file (by name or by media type).
    Type,
    /// Larger than `MAX_ASSET_BYTES`.
    TooLarge,
    /// Empty, or the bytes do not match the declared type (or the SVG carries script).
    Content,
}

impl Problem {
    fn code(self) -> &'static str {
        match self {
            Problem::Type => "design.image_type",
            Problem::TooLarge => "design.image_too_large",
            Problem::Content => "design.image_content",
        }
    }

    pub fn error(self, detail: impl std::fmt::Display) -> HostError {
        HostError::invalid_argument(format!("{}: {detail}", self.code()))
    }
}

/// A dropped image, read and checked.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DroppedImage {
    pub name: String,
    pub media_type: &'static str,
    pub data_base64: String,
    pub byte_length: usize,
}

/// Media type for a file name, by extension (case-insensitive).
pub fn media_type_for(name: &str) -> Option<&'static str> {
    let extension = Path::new(name).extension()?.to_str()?.to_ascii_lowercase();
    match extension.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "svg" => Some("image/svg+xml"),
        _ => None,
    }
}

fn is_svg(bytes: &[u8]) -> bool {
    let text = match std::str::from_utf8(bytes) {
        Ok(text) => text.trim_start_matches('\u{feff}').trim_start(),
        Err(_) => return false,
    };
    let lower = text.to_ascii_lowercase();
    // Inert in an <img> and ignored by Typst, but there is no reason to keep it.
    let active = ["<script", "<foreignobject", "javascript:"]
        .iter()
        .any(|needle| lower.contains(needle));
    lower.starts_with('<') && lower.contains("<svg") && !active
}

fn signature_matches(media_type: &str, bytes: &[u8]) -> bool {
    match media_type {
        "image/png" => bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]),
        "image/jpeg" => bytes.starts_with(&[0xff, 0xd8, 0xff]),
        "image/webp" => bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        "image/svg+xml" => is_svg(bytes),
        _ => false,
    }
}

/// Checks bytes declared as `media_type`.
pub fn check(media_type: &str, bytes: &[u8]) -> Result<(), Problem> {
    if !MEDIA_TYPES.contains(&media_type) {
        return Err(Problem::Type);
    }
    if bytes.is_empty() {
        return Err(Problem::Content);
    }
    if bytes.len() > MAX_ASSET_BYTES {
        return Err(Problem::TooLarge);
    }
    if !signature_matches(media_type, bytes) {
        return Err(Problem::Content);
    }
    Ok(())
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    sha2::Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Reads an image file the user dropped onto the designer. Only an absolute path to a regular
/// file with an image extension is read, and never more than the cap (plus one byte to notice).
pub fn read_dropped(path: &Path) -> HostResult<DroppedImage> {
    if !path.is_absolute() {
        return Err(HostError::invalid_argument(
            "design.image_path: not absolute",
        ));
    }
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let media_type = media_type_for(&name).ok_or_else(|| Problem::Type.error(&name))?;
    let io = |error: std::io::Error| HostError::Io {
        message: error.to_string(),
    };
    let meta = fs::metadata(path).map_err(io)?;
    if !meta.is_file() {
        return Err(Problem::Type.error("not a file"));
    }
    if meta.len() > MAX_ASSET_BYTES as u64 {
        return Err(Problem::TooLarge.error(meta.len()));
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    fs::File::open(path)
        .map_err(io)?
        .take(MAX_ASSET_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(io)?;
    check(media_type, &bytes).map_err(|problem| problem.error(bytes.len()))?;
    Ok(DroppedImage {
        name,
        media_type,
        data_base64: base64::engine::general_purpose::STANDARD.encode(&bytes),
        byte_length: bytes.len(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13];

    #[test]
    fn signatures_and_types_are_checked() {
        assert_eq!(check("image/png", PNG), Ok(()));
        assert_eq!(check("image/jpeg", PNG), Err(Problem::Content));
        assert_eq!(check("image/gif", PNG), Err(Problem::Type));
        assert_eq!(check("image/png", &[]), Err(Problem::Content));
        assert_eq!(check("image/jpeg", &[0xff, 0xd8, 0xff, 0xe0]), Ok(()));
        assert_eq!(check("image/webp", b"RIFF\0\0\0\0WEBPVP8 "), Ok(()));
        let svg = b"<?xml version=\"1.0\"?><svg xmlns=\"http://www.w3.org/2000/svg\"/>";
        assert_eq!(check("image/svg+xml", svg), Ok(()));
        let scripted = b"<svg><script>alert(1)</script></svg>";
        assert_eq!(check("image/svg+xml", scripted), Err(Problem::Content));
        let mut big = PNG.to_vec();
        big.resize(MAX_ASSET_BYTES + 1, 0);
        assert_eq!(check("image/png", &big), Err(Problem::TooLarge));
    }

    #[test]
    fn extensions_map_to_media_types() {
        assert_eq!(media_type_for("Logo.PNG"), Some("image/png"));
        assert_eq!(media_type_for("a.jpeg"), Some("image/jpeg"));
        assert_eq!(media_type_for("a.svg"), Some("image/svg+xml"));
        assert_eq!(media_type_for("a.gif"), None);
        assert_eq!(media_type_for("noext"), None);
    }

    #[test]
    fn reads_a_dropped_png_and_refuses_bad_files() {
        let dir = tempfile::tempdir().unwrap();
        let good = dir.path().join("logo.png");
        fs::write(&good, PNG).unwrap();
        let image = read_dropped(&good).unwrap();
        assert_eq!(image.media_type, "image/png");
        assert_eq!(image.byte_length, PNG.len());
        assert_eq!(image.name, "logo.png");

        let text = dir.path().join("notes.txt");
        fs::write(&text, b"hello").unwrap();
        let error = read_dropped(&text).unwrap_err().to_string();
        assert!(error.contains("design.image_type"), "{error}");

        let fake = dir.path().join("fake.png");
        fs::write(&fake, b"not a png").unwrap();
        let error = read_dropped(&fake).unwrap_err().to_string();
        assert!(error.contains("design.image_content"), "{error}");

        let big = dir.path().join("big.png");
        let mut bytes = PNG.to_vec();
        bytes.resize(MAX_ASSET_BYTES + 10, 0);
        fs::write(&big, bytes).unwrap();
        let error = read_dropped(&big).unwrap_err().to_string();
        assert!(error.contains("design.image_too_large"), "{error}");

        let folder = dir.path().join("folder.png");
        fs::create_dir(&folder).unwrap();
        assert!(read_dropped(&folder).is_err());
        assert!(read_dropped(Path::new("relative.png")).is_err());
    }
}
