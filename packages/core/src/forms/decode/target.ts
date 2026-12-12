import type { FieldId, FieldTarget } from "../types.js";

const FORBIDDEN_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Parses a backend write path (`a.b.0.c` or `a.b[0].c`) into segments. A numeric segment is an array index.
 * Returns `undefined` for empty or forbidden segments.
 */
export function parseTarget(raw: string): FieldTarget | undefined {
  const normalized = raw.trim().replace(/\[(\d+)\]/g, ".$1");
  if (normalized === "") return undefined;
  const path: (string | number)[] = [];
  for (const segment of normalized.split(".")) {
    if (segment === "" || FORBIDDEN_SEGMENTS.has(segment)) return undefined;
    path.push(/^\d+$/.test(segment) ? Number(segment) : segment);
  }
  return { path };
}

export interface TargetPolicy {
  /** True when the intent already carries a root `email`; the form then never writes it (C11). */
  readonly intentHasEmail: boolean;
}

/**
 * Step 1 allowlist of confirm-body targets a customer-typed value may reach. Everything else (card data, `description`,
 * `metadata.*`, `order_details.*`, `customer.date_of_birth`, other payment method bodies) is rejected.
 * SECURITY: also called by the confirm contributor as a second check, so a bug in the config decode cannot widen it.
 */
export function isAllowedTarget(path: readonly (string | number)[], policy: TargetPolicy): boolean {
  const segments: string[] = [];
  for (const segment of path) {
    if (typeof segment !== "string" || FORBIDDEN_SEGMENTS.has(segment) || segment === "")
      return false;
    segments.push(segment);
  }
  const [root, second, third] = segments;
  if (root === "payment_method_data") return second === "billing" && segments.length >= 3;
  if (root === "shipping") return segments.length >= 2;
  if (root === "email") return segments.length === 1 && !policy.intentHasEmail;
  if (root === "customer") {
    return (
      segments.length === 3 &&
      second === "document_details" &&
      (third === "document_type" || third === "document_number")
    );
  }
  return false;
}

/** Stable field id of a target: the write path, without the `payment_method_data.` prefix of billing. */
export function fieldIdOfTarget(target: FieldTarget): FieldId {
  const path = target.path[0] === "payment_method_data" ? target.path.slice(1) : target.path;
  return path.join(".");
}
