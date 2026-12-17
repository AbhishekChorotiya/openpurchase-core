// Normalizes a backend timestamp to ISO 8601 UTC.
// E1's intent_data.created/expires_on serialize as "2026-12-07 10:00:00.0" (UTC, no zone), unlike other ISO 8601 fields.
const PRIMITIVE_DATE_TIME = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?$/;

// Returns undefined when unreadable.
export function readTimestamp(value: string): string | undefined {
  const primitive = PRIMITIVE_DATE_TIME.exec(value);
  const iso = primitive
    ? `${primitive[1] ?? ""}T${primitive[2] ?? ""}.${(primitive[3] ?? "").padEnd(3, "0").slice(0, 3)}Z`
    : value;
  const time = Date.parse(iso);
  return Number.isNaN(time) ? undefined : new Date(time).toISOString();
}
