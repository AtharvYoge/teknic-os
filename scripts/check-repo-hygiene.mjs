// Fails when the repository tracks something that must never be committed: secrets, databases,
// company documents, or text that looks like real contact, tax or bank details.
// Fixtures must be synthetic (SYN-*, "Sample Customer", example.com). Runs in `pnpm check` and CI.
// Findings print the file, line and kind only, never the matched value.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const FORBIDDEN_FILES = [
  { pattern: /(^|\/)\.env(\.(?!example$)[^/]+)?$/, kind: "environment file" },
  { pattern: /\.(db|db-wal|db-shm|db\.partial|sqlite|sqlite3)$/i, kind: "database file" },
  { pattern: /\.(pdf|xls|xlsx|doc|docx)$/i, kind: "company document" },
  { pattern: /\.(pem|key|p12|pfx|jks|keystore)$/i, kind: "key or certificate" },
  { pattern: /(^|\/)bootstrap\.json$/, kind: "local data-root configuration" },
];

const SUSPICIOUS_TEXT = [
  { pattern: /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/, kind: "GSTIN" },
  { pattern: /\b[A-Z]{5}\d{4}[A-Z]\b/, kind: "PAN" },
  { pattern: /\b[A-Z]{4}0[A-Z0-9]{6}\b/, kind: "IFSC code" },
  { pattern: /\bUDYAM-[A-Z]{2}-\d{2}-\d{7}\b/, kind: "Udyam registration number" },
  {
    pattern: /(?<![\w.%+-])(?!git@)[\w.%+-]+@(?!example\.(?:com|org|net|in)\b)[A-Za-z][A-Za-z0-9-]*(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/,
    kind: "email address",
  },
  { pattern: /\+91[\s-]?[6-9]\d{4}[\s-]?\d{5}\b/, kind: "phone number" },
  { pattern: /\b[6-9]\d{4}[\s-]\d{5}\b/, kind: "phone number" },
  { pattern: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/, kind: "API key" },
  { pattern: /\bAIza[0-9A-Za-z_-]{35}\b/, kind: "API key" },
  { pattern: /\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{40,}/, kind: "GitHub token" },
  { pattern: /\bAKIA[0-9A-Z]{16}\b/, kind: "AWS access key" },
  { pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, kind: "private key" },
];

// Generated or binary files that cannot carry hand-written data.
const SKIP_CONTENT = /(^|\/)(pnpm-lock\.yaml|Cargo\.lock)$|\.(png|ico|icns|jpg|jpeg|gif|webp|woff2?|ttf|otf)$/i;

const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
  encoding: "utf8",
})
  .split("\0")
  .filter(Boolean);

const findings = [];
for (const file of files) {
  for (const { pattern, kind } of FORBIDDEN_FILES) {
    if (pattern.test(file)) findings.push(`${file}: ${kind} must not be committed`);
  }
  if (SKIP_CONTENT.test(file)) continue;

  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    continue;
  }
  if (text.includes("\0")) continue;

  text.split(/\r?\n/).forEach((line, index) => {
    const kinds = new Set(SUSPICIOUS_TEXT.filter(({ pattern }) => pattern.test(line)).map(({ kind }) => kind));
    for (const kind of kinds) findings.push(`${file}:${index + 1}: looks like a real ${kind}`);
  });
}

if (findings.length > 0) {
  console.error(`Repository hygiene check failed (${findings.length} finding(s)):`);
  for (const finding of findings) console.error(`  ${finding}`);
  console.error("Use synthetic fixtures only (SYN-*, Sample Customer, example.com). See PRODUCT_SPEC.md.");
  process.exit(1);
}
console.log(`Repository hygiene check passed: ${files.length} files, synthetic data only.`);
