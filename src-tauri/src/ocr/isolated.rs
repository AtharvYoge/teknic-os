//! OCR in a child process. The Windows image and PDF decoders run native code: a malformed or
//! unusual scan can crash the process that calls them, and a Rust thread cannot catch that. The
//! app therefore starts a copy of itself with `WORKER_FLAG`, sends the bytes on stdin and reads
//! the pages as JSON from stdout. A crash or a hang ends only the child; the scan records the
//! file as unread and goes on. PDF text extraction (`pdf_text`) runs the same way, with its own
//! flag, because a malformed PDF can still overflow the parser's stack.

use std::io::{Read, Write};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use super::{pdf_text, recognize_bytes, OcrPageDto};
use crate::error::{HostError, HostResult};

pub const WORKER_FLAG: &str = "--teknic-ocr-worker";
pub const PDF_TEXT_FLAG: &str = "--teknic-pdf-text-worker";
const TIMEOUT: Duration = Duration::from_secs(120);

/// What a worker process does with the bytes it is given.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Job {
    Ocr,
    PdfText,
}

impl Job {
    pub fn from_flag(flag: &str) -> Option<Job> {
        match flag {
            WORKER_FLAG => Some(Job::Ocr),
            PDF_TEXT_FLAG => Some(Job::PdfText),
            _ => None,
        }
    }

    fn flag(self) -> &'static str {
        match self {
            Job::Ocr => WORKER_FLAG,
            Job::PdfText => PDF_TEXT_FLAG,
        }
    }

    fn run(self, bytes: &[u8]) -> HostResult<Vec<OcrPageDto>> {
        match self {
            Job::Ocr => recognize_bytes(bytes),
            Job::PdfText => pdf_text::extract_pages(bytes),
        }
    }
}

/// What the child writes to stdout.
#[derive(Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum WorkerReply {
    Pages(Vec<OcrPageDto>),
    Failed(String),
}

pub fn parse_reply(stdout: &[u8]) -> HostResult<Vec<OcrPageDto>> {
    match serde_json::from_slice::<WorkerReply>(stdout) {
        Ok(WorkerReply::Pages(pages)) => Ok(pages),
        Ok(WorkerReply::Failed(code)) if code == "ocr_failed" => {
            Err(HostError::invalid_argument("ocr_failed"))
        }
        Ok(WorkerReply::Failed(_)) => Err(HostError::unavailable("ocr_unavailable")),
        Err(_) => Err(HostError::unavailable("ocr_crashed")),
    }
}

/// Runs in the child: stdin bytes in, one JSON reply out. Returns the process exit code.
pub fn worker_main(job: Job) -> i32 {
    let mut bytes = Vec::new();
    if std::io::stdin().read_to_end(&mut bytes).is_err() {
        return 2;
    }
    let reply = match job.run(&bytes) {
        Ok(pages) => WorkerReply::Pages(pages),
        Err(HostError::InvalidArgument { .. }) => WorkerReply::Failed("ocr_failed".into()),
        Err(_) => WorkerReply::Failed("ocr_unavailable".into()),
    };
    let Ok(json) = serde_json::to_vec(&reply) else {
        return 2;
    };
    match std::io::stdout().write_all(&json) {
        Ok(()) => 0,
        Err(_) => 2,
    }
}

/// OCRs `bytes` in a child process with a time limit.
pub fn recognize_isolated(bytes: &[u8]) -> HostResult<Vec<OcrPageDto>> {
    run_isolated(Job::Ocr, bytes)
}

/// Reads the text layer of a PDF in a child process with a time limit.
pub fn pdf_text_isolated(bytes: &[u8]) -> HostResult<Vec<OcrPageDto>> {
    run_isolated(Job::PdfText, bytes)
}

fn run_isolated(job: Job, bytes: &[u8]) -> HostResult<Vec<OcrPageDto>> {
    let exe = std::env::current_exe().map_err(|_| HostError::unavailable("ocr_unavailable"))?;
    let mut command = Command::new(exe);
    command
        .arg(job.flag())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = command
        .spawn()
        .map_err(|_| HostError::unavailable("ocr_unavailable"))?;
    let mut stdin = child.stdin.take();
    let input = bytes.to_vec();
    let writer = std::thread::spawn(move || {
        if let Some(pipe) = stdin.as_mut() {
            let _ = pipe.write_all(&input);
        }
        drop(stdin);
    });
    let mut stdout = child.stdout.take();
    let reader = std::thread::spawn(move || {
        let mut out = Vec::new();
        if let Some(pipe) = stdout.as_mut() {
            let _ = pipe.read_to_end(&mut out);
        }
        out
    });
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if started.elapsed() > TIMEOUT => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(_) => break None,
        }
    };
    let _ = writer.join();
    let out = reader.join().unwrap_or_default();
    match status {
        None => {
            log::warn!("{job:?} worker timed out and was stopped");
            Err(HostError::unavailable("ocr_timeout"))
        }
        Some(status) if !status.success() => {
            log::warn!("{job:?} worker ended abnormally: {status}");
            Err(HostError::unavailable("ocr_crashed"))
        }
        Some(_) => parse_reply(&out),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flags_name_their_jobs() {
        assert_eq!(Job::from_flag(WORKER_FLAG), Some(Job::Ocr));
        assert_eq!(Job::from_flag(PDF_TEXT_FLAG), Some(Job::PdfText));
        assert_eq!(Job::from_flag("--other"), None);
        assert_eq!(Job::from_flag(Job::PdfText.flag()), Some(Job::PdfText));
    }

    #[test]
    fn replies_round_trip_and_garbage_means_the_worker_crashed() {
        let pages = vec![OcrPageDto {
            page: 1,
            text: "SYN-001".into(),
            confidence: None,
        }];
        let json = serde_json::to_vec(&WorkerReply::Pages(pages)).expect("json");
        assert_eq!(parse_reply(&json).expect("pages")[0].text, "SYN-001");
        let failed = serde_json::to_vec(&WorkerReply::Failed("ocr_failed".into())).expect("json");
        assert!(matches!(
            parse_reply(&failed),
            Err(HostError::InvalidArgument { .. })
        ));
        assert_eq!(parse_reply(b""), Err(HostError::unavailable("ocr_crashed")));
        assert_eq!(
            parse_reply(b"{\"pages\":[{\"pa"),
            Err(HostError::unavailable("ocr_crashed"))
        );
    }
}
