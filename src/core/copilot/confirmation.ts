import type { Language } from "@/i18n/languages";

const YES = /^(yes|y|confirm|finalize|go ahead|हो|होय|नक्की|अंतिम करा)\b/iu;
const NO = /^(no|n|नाही|रद्द)\b/iu;

export function isConfirmation(text: string, kind: "yes" | "no"): boolean {
  const trimmed = text.trim();
  return kind === "yes" ? YES.test(trimmed) : NO.test(trimmed);
}

/** The model cannot set this. Only the user's own yes/no, in the UI language, can. */
export function confirmationFromUser(text: string, _language: Language): "yes" | "no" | null {
  if (isConfirmation(text, "yes")) return "yes";
  if (isConfirmation(text, "no")) return "no";
  return null;
}
