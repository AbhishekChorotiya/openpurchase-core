// SECURITY: scrubs card data, credentials and PII out of telemetry strings and attribute maps.
import type { TelemetryValue } from "./record.js";

const MAX_STRING_LENGTH = 256;
// Detectors run on a bounded prefix so a huge string cannot make the regexes slow.
const MAX_SCAN_LENGTH = 1024;
const MAX_DEPTH = 5;
const MAX_ITEMS = 50;
const REDACTED = "[REDACTED]";
// A card number passed as a number has at least 13 digits.
const MIN_PAN_LIKE_INTEGER = 1e12;

// SECURITY: key denylist (doc 08 §6); 5+ letter terms match anywhere, shorter ones only a word's start.
const DENIED_KEY_TERMS: readonly string[] = [
  "card",
  "cvc",
  "cvv",
  "pan",
  "exp",
  "secret",
  "authorization",
  "apikey",
  "token",
  "email",
  "phone",
  "name",
  "address",
  "line1",
  "line2",
  "line3",
  "zip",
  "postal",
  "iban",
  "account",
  "routing",
  "vpa",
  "document",
  "cpf",
  "cnpj",
  "otp",
  "creq",
  "cres",
  "paymentdata",
  "tokenizationdata",
  "credential",
  "last4",
  "nickname",
  "savedpaymentmethod",
  "ip",
];

// Keeps scheme, host and path; drops user info, query and fragment.
const URL_PATTERN = /\b([a-z][a-z\d+.-]*:\/\/)(?:[^\s/?#@]*@)?([^\s/?#]*)([^\s?#]*)\S*/gi;
const JWT_PATTERN = /\beyJ[\w-]*\.[\w-]+\.[\w-]*/g;
// `pay_…_secret_…` client secrets and `cs_…` tokens.
const SECRET_PATTERN = /[\w-]*_secret_[\w-]*|\bcs_[\w-]+/g;
const EMAIL_PATTERN = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
// 13 or more digits, optionally grouped with spaces or dashes as card numbers are typed.
const PAN_PATTERN = /\d(?:[ -]?\d){12,}/g;
const BASE64_PATTERN = /[A-Za-z\d+/_-]{40,}={0,2}/g;

export function redactString(value: string): string {
  return value
    .slice(0, MAX_SCAN_LENGTH)
    .replace(URL_PATTERN, "$1$2$3")
    .replace(JWT_PATTERN, "[JWT]")
    .replace(SECRET_PATTERN, "[SECRET]")
    .replace(EMAIL_PATTERN, "[EMAIL]")
    .replace(PAN_PATTERN, "[PAN]")
    .replace(BASE64_PATTERN, (match) => (isMixedAlphanumeric(match) ? "[B64]" : match))
    .slice(0, MAX_STRING_LENGTH);
}

// Top-level keys skip the denylist (catalog/SDK-authored, reviewed, some would false-positive); nested keys are checked.
export function redactAttributes(attributes: object): Record<string, TelemetryValue> {
  const result: Record<string, TelemetryValue> = {};
  for (const [key, value] of Object.entries(attributes)) {
    const redacted = redactValue(value, 0, new WeakSet());
    if (redacted !== undefined) result[key] = redacted;
  }
  return result;
}

function redactValue(
  value: unknown,
  depth: number,
  ancestors: WeakSet<object>,
): TelemetryValue | undefined {
  switch (typeof value) {
    case "string":
      return redactString(value);
    case "number":
      return redactNumber(value);
    case "boolean":
      return value;
    case "object":
      break;
    default:
      return undefined;
  }
  if (value === null) return null;
  if (ancestors.has(value)) return "[CYCLE]";
  if (depth >= MAX_DEPTH) return "[DEPTH]";

  ancestors.add(value);
  try {
    return Array.isArray(value)
      ? redactArray(value, depth, ancestors)
      : redactObject(value, depth, ancestors);
  } finally {
    // Only ancestors count as cycles; the same object may appear twice side by side.
    ancestors.delete(value);
  }
}

function redactArray(
  items: readonly unknown[],
  depth: number,
  ancestors: WeakSet<object>,
): TelemetryValue[] {
  return items
    .slice(0, MAX_ITEMS)
    .map((item: unknown) => redactValue(item, depth + 1, ancestors) ?? null);
}

function redactObject(
  object: object,
  depth: number,
  ancestors: WeakSet<object>,
): Record<string, TelemetryValue> {
  const result: Record<string, TelemetryValue> = {};
  for (const [key, item] of Object.entries(object).slice(0, MAX_ITEMS)) {
    const redacted = isDeniedKey(key) ? REDACTED : redactValue(item, depth + 1, ancestors);
    // SECURITY: keys of free-form objects can be data too (`{ "4242…": 1 }`).
    if (redacted !== undefined) result[redactString(key)] = redacted;
  }
  return result;
}

function redactNumber(value: number): TelemetryValue {
  if (!Number.isFinite(value)) return null;
  // SECURITY: a card number passed as a number still has 13+ digits.
  return Number.isInteger(value) && Math.abs(value) >= MIN_PAN_LIKE_INTEGER ? "[PAN]" : value;
}

function isDeniedKey(key: string): boolean {
  const words = key
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z\d]+/);
  const joined = words.join("");
  return DENIED_KEY_TERMS.some((term) =>
    term.length >= 5 ? joined.includes(term) : words.some((word) => word.startsWith(term)),
  );
}

// Encoded data mixes cases and digits; ids, paths and hex hashes do not, so they are kept.
function isMixedAlphanumeric(value: string): boolean {
  return /[A-Z]/.test(value) && /[a-z]/.test(value) && /\d/.test(value);
}
