//! UTC timestamps for migration records and backup file names (no timezone database needed).

use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UtcTimestamp {
    unix_millis: u64,
}

impl UtcTimestamp {
    pub fn now() -> Self {
        let elapsed = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default();
        Self::from_unix_millis(elapsed.as_millis() as u64)
    }

    pub fn from_unix_millis(unix_millis: u64) -> Self {
        Self { unix_millis }
    }

    fn parts(self) -> (i64, u32, u32, u64, u64, u64, u64) {
        let secs = self.unix_millis / 1000;
        let (year, month, day) = civil_from_days((secs / 86_400) as i64);
        let of_day = secs % 86_400;
        (
            year,
            month,
            day,
            of_day / 3600,
            (of_day % 3600) / 60,
            of_day % 60,
            self.unix_millis % 1000,
        )
    }

    /// `2026-09-27T14:05:09.120Z`, the same format SQLite's `strftime('%Y-%m-%dT%H:%M:%fZ')` produces.
    pub fn iso(self) -> String {
        let (y, mo, d, h, mi, s, ms) = self.parts();
        format!("{y:04}-{mo:02}-{d:02}T{h:02}:{mi:02}:{s:02}.{ms:03}Z")
    }

    pub fn unix_millis(self) -> u64 {
        self.unix_millis
    }

    /// `20260927T140509Z`, safe in file names on every platform.
    pub fn compact(self) -> String {
        let (y, mo, d, h, mi, s, _) = self.parts();
        format!("{y:04}{mo:02}{d:02}T{h:02}{mi:02}{s:02}Z")
    }
}

/// Days since 1970-01-01 to a proleptic Gregorian date (Howard Hinnant's algorithm).
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_known_instants() {
        assert_eq!(
            UtcTimestamp::from_unix_millis(0).iso(),
            "1970-01-01T00:00:00.000Z"
        );
        assert_eq!(
            UtcTimestamp::from_unix_millis(951_782_400_000).iso(),
            "2000-02-29T00:00:00.000Z"
        );
        let t = UtcTimestamp::from_unix_millis(1_700_000_000_042);
        assert_eq!(t.iso(), "2023-11-14T22:13:20.042Z");
        assert_eq!(t.compact(), "20231114T221320Z");
    }
}
