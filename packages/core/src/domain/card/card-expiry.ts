// Card expiry validation with an injected clock.
import type { OpErrorCode } from "../../errors/codes.js";
import { err, ok, type Result } from "../../lib/result.js";

export interface ValidExpiry {
  /** Two digits, `01`-`12`. */
  readonly month: string;
  /** Four digits. */
  readonly year: string;
}

const MAX_YEARS_AHEAD = 50;

/**
 * A card is valid through the end of its expiry month. `now` is epoch milliseconds (ClockPort.now()).
 * The month is compared in UTC so the result does not depend on the device time zone.
 */
export function validateExpiry(
  month: string,
  year: string,
  now: number,
): Result<ValidExpiry, OpErrorCode> {
  if (month === "" || year === "") return err("expiry_incomplete");
  if (!/^\d{1,2}$/.test(month) || !/^\d+$/.test(year)) return err("expiry_invalid");
  if (year.length === 1 || year.length === 3) return err("expiry_incomplete");
  if (year.length > 4) return err("expiry_invalid");

  const monthNumber = Number(month);
  if (monthNumber < 1 || monthNumber > 12) return err("expiry_invalid");
  const yearNumber = year.length === 2 ? 2000 + Number(year) : Number(year);

  const current = new Date(now);
  const currentYear = current.getUTCFullYear();
  const monthsAhead = (yearNumber - currentYear) * 12 + (monthNumber - (current.getUTCMonth() + 1));
  if (monthsAhead < 0) return err("expiry_in_past");
  if (monthsAhead > MAX_YEARS_AHEAD * 12) return err("expiry_invalid");

  return ok({ month: String(monthNumber).padStart(2, "0"), year: String(yearNumber) });
}

// Whether the card's last valid month is before `now` (epoch milliseconds, ClockPort.now()), compared in UTC.
export function isExpiryPast(month: number, year: number, now: number): boolean {
  const current = new Date(now);
  return year * 12 + month < current.getUTCFullYear() * 12 + (current.getUTCMonth() + 1);
}
