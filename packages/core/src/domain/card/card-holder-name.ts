// Cardholder name validation.
import type { OpErrorCode } from "../../errors/codes.js";
import { err, ok, type Result } from "../../lib/result.js";

const MAX_LENGTH = 100;

/** Trims the name and checks it is 1-100 characters and not digits only. */
export function validateCardholderName(name: string): Result<string, OpErrorCode> {
  const trimmed = name.trim();
  if (trimmed === "") return err("field_required");
  if (trimmed.length > MAX_LENGTH || /^[\d\s]+$/.test(trimmed)) return err("field_invalid");
  return ok(trimmed);
}
