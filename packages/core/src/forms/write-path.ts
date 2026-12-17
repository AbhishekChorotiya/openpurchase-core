// Write-path policy of the builder (docs 24 and 10): which confirm-body paths a collected value may reach.
// The config decides where a value goes (denylist); the builder only refuses paths that could harm the payment.
import type { PlannedFieldId, FieldTarget } from "./types.js";

const FORBIDDEN_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

/** Root keys owned by the SDK or the payment itself: a collected value never goes there, at any depth. */
const DENIED_ROOTS = new Set([
  "client_secret",
  "payment_method",
  "payment_method_type",
  "payment_token",
  "return_url",
  "amount",
  "currency",
  "customer_id",
  "confirm",
  "mandate_data",
  "customer_acceptance",
  "browser_info",
  "setup_future_usage",
  "off_session",
  "profile_id",
  "merchant_id",
  "payment_id",
  "business_country",
  "business_label",
  "capture_method",
  "authentication_type",
  "routing",
  "connector",
  "merchant_connector_details",
  "request_external_three_ds_authentication",
  "payment_link",
]);

/** Keys under `payment_method_data` that another confirm contributor writes (new card, saved card token). */
const DENIED_PAYMENT_METHOD_DATA_KEYS = new Set(["card", "card_token"]);

/** Largest array index a form may write; a larger one would build a sparse array. */
const MAX_ARRAY_INDEX = 99;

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

export interface WritePathPolicy {
  /** True when the intent already carries a root `email`; the form then never writes it (C11). */
  readonly intentHasEmail: boolean;
}

/**
 * Denylist of confirm-body paths a collected value must not reach: card data (`payment_method_data.card.*`), the
 * payment's own keys (`client_secret`, `amount`, `currency`, `return_url`, mandate and acceptance data, ...), the
 * `payment_method_data` root itself, prototype segments, and any segment that is not a string or an array index.
 * A root `email` is allowed only when the intent has none, so a prefilled email is never overwritten.
 * SECURITY: the single implementation, used by the builder's patch and by the confirm contributor, so a bug in a
 * provider's decode cannot widen what a form writes.
 */
export function isAllowedWritePath(
  path: readonly (string | number)[],
  policy: WritePathPolicy,
): boolean {
  if (path.length === 0) return false;
  const segments: (string | number)[] = [];
  for (const segment of path) {
    if (typeof segment === "number") {
      if (!Number.isSafeInteger(segment) || segment < 0 || segment > MAX_ARRAY_INDEX) return false;
    } else if (typeof segment !== "string" || segment === "" || FORBIDDEN_SEGMENTS.has(segment)) {
      return false;
    }
    segments.push(segment);
  }
  const [root, second] = segments;
  if (typeof root !== "string" || DENIED_ROOTS.has(root)) return false;
  if (root === "email") return segments.length === 1 && !policy.intentHasEmail;
  if (root === "payment_method_data") {
    return (
      segments.length >= 2 &&
      !(typeof second === "string" && DENIED_PAYMENT_METHOD_DATA_KEYS.has(second))
    );
  }
  return true;
}

/** Stable field id of a target: the write path, without the `payment_method_data.` prefix of billing (a root `billing.*` path gets a `root.` prefix so the two never collide). */
export function fieldIdOfTarget(target: FieldTarget): PlannedFieldId {
  if (target.path[0] === "payment_method_data") return target.path.slice(1).join(".");
  // A root `billing.*` path is a different body location from `payment_method_data.billing.*`: its id stays distinct.
  if (target.path[0] === "billing") return `root.${target.path.join(".")}`;
  return target.path.join(".");
}
