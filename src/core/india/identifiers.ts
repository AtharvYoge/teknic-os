const PAN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const UDYAM = /^UDYAM-[A-Z]{2}-[0-9]{2}-[0-9]{7}$/;
const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const PINCODE = /^[1-9][0-9]{5}$/;
const EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

export function isPan(value: string): boolean {
  return PAN.test(value);
}

export function isUdyam(value: string): boolean {
  return UDYAM.test(value);
}

export function isIfsc(value: string): boolean {
  return IFSC.test(value);
}

export function isPincode(value: string): boolean {
  return PINCODE.test(value);
}

export function isEmail(value: string): boolean {
  return value.length <= 200 && EMAIL.test(value);
}

/** Landline or mobile. Digits, spaces, +, hyphens and brackets; 6 to 15 digits. */
export function isPhone(value: string): boolean {
  if (value.length < 6 || value.length > 20) return false;
  if (!/^[0-9+\-() ]+$/.test(value)) return false;
  const digits = value.replace(/\D/g, "").length;
  return digits >= 6 && digits <= 15;
}

export function isAccountNumber(value: string): boolean {
  return /^[0-9]{9,18}$/.test(value);
}
