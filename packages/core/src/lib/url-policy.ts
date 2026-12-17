// URL policy for backend-supplied and merchant-supplied URLs (doc 09 §7): pure, judged on the parsed URL.

// Core has no DOM/Node types, so declare only the URL members the policy reads.
interface ParsedUrl {
  readonly href: string;
  readonly origin: string;
  readonly protocol: string;
  readonly username: string;
  readonly password: string;
  readonly hostname: string;
  readonly pathname: string;
  readonly hash: string;
  readonly searchParams: { forEach(callback: (value: string, key: string) => void): void };
}
declare const URL: new (url: string) => ParsedUrl;

export interface UrlPolicyOptions {
  // Dev builds only: lets http://localhost and http://127.0.0.1 pass as backend URLs.
  readonly canUseLocalHttp?: boolean | undefined;
  // Backend URLs on the SDK's own origin are rejected: a same-origin frame could read the controller.
  readonly sdkOrigin?: string | undefined;
}

export type UrlRejection = "parse" | "length" | "scheme" | "credentials" | "sdk_origin";
export type UrlCheck =
  | { readonly ok: true; readonly url: ParsedUrl }
  | { readonly ok: false; readonly reason: UrlRejection };

const MAX_BACKEND_URL_LENGTH = 8192;
const MAX_RETURN_URL_LENGTH = 2048;
// The effective returnUrl plus the three params the backend appends.
const MAX_REDIRECT_MODE_URL_LENGTH = 4096;
const REDIRECT_MODE_PARAMS: ReadonlySet<string> = new Set([
  "payment_id",
  "status",
  "payment_intent_client_secret",
]);

const isLocalHost = (url: ParsedUrl): boolean =>
  url.hostname === "localhost" || url.hostname === "127.0.0.1";

function checkUrl(
  raw: string,
  maxLength: number,
  isHttpAllowed: (url: ParsedUrl) => boolean,
): UrlCheck {
  if (raw.length > maxLength) return { ok: false, reason: "length" };
  let url: ParsedUrl;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "parse" };
  }
  // SECURITY: judge the parsed protocol, never a raw prefix: the parser strips tabs and newlines.
  const isAllowedScheme =
    url.protocol === "https:" || (url.protocol === "http:" && isHttpAllowed(url));
  if (!isAllowedScheme) return { ok: false, reason: "scheme" };
  if (url.username !== "" || url.password !== "") return { ok: false, reason: "credentials" };
  return { ok: true, url };
}

// A URL the backend asked the page to open or load: https only.
export function checkBackendUrl(raw: string, options: UrlPolicyOptions = {}): UrlCheck {
  const checked = checkUrl(
    raw,
    MAX_BACKEND_URL_LENGTH,
    (url) => options.canUseLocalHttp === true && isLocalHost(url),
  );
  if (checked.ok && options.sdkOrigin !== undefined && checked.url.origin === options.sdkOrigin) {
    return { ok: false, reason: "sdk_origin" };
  }
  return checked;
}

// The origin of an already-trusted URL (the configured API base), or undefined when it does not parse.
export function originOf(raw: string): string | undefined {
  try {
    return new URL(raw).origin;
  } catch {
    return undefined;
  }
}

const MAX_HOSTNAME_LENGTH = 253;
const HOSTNAME_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

// The hostname of the merchant page's origin, for `x-merchant-domain` (DNS names and IPv4 only).
// Undefined when the origin is not an http(s) origin or its host is anything else, so no odd value reaches a header.
export function hostnameOfOrigin(raw: string): string | undefined {
  let url: ParsedUrl;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  const { hostname } = url;
  const isHostname =
    hostname.length <= MAX_HOSTNAME_LENGTH &&
    hostname.split(".").every((label) => HOSTNAME_LABEL.test(label));
  return isHostname ? hostname : undefined;
}

// The merchant's returnUrl: https, or http for local development.
export function checkReturnUrl(raw: string): UrlCheck {
  return checkUrl(raw, MAX_RETURN_URL_LENGTH, isLocalHost);
}

function queryPairs(url: ParsedUrl): [string, string][] {
  const pairs: [string, string][] = [];
  url.searchParams.forEach((value, key) => {
    pairs.push([key, value]);
  });
  return pairs;
}

// A DDC page may only send the browser back to the returnUrl, optionally with the backend's three params.
// Returns the normalized URL to navigate to (never the raw string), or undefined when it breaks the rule.
export function redirectModeHref(raw: string, returnUrl: string | undefined): string | undefined {
  if (returnUrl === undefined) return undefined;
  const expected = checkReturnUrl(returnUrl);
  const actual = checkUrl(raw, MAX_REDIRECT_MODE_URL_LENGTH, isLocalHost);
  if (!expected.ok || !actual.ok) return undefined;
  const { url: base } = expected;
  const { url } = actual;
  if (!hasSameLocation(url, base)) return undefined;

  const basePairs = queryPairs(base);
  const extras = removeBaseQuery(queryPairs(url), basePairs);
  if (extras === undefined) return undefined;
  const baseKeys = new Set(basePairs.map(([key]) => key));
  return areOnlyBackendParams(extras, baseKeys) ? url.href : undefined;
}

function hasSameLocation(url: ParsedUrl, base: ParsedUrl): boolean {
  return url.origin === base.origin && url.pathname === base.pathname && url.hash === base.hash;
}

// Each of the base's pairs must appear once in `pairs`; returns what is left, or undefined when one is missing.
function removeBaseQuery(
  pairs: [string, string][],
  basePairs: [string, string][],
): [string, string][] | undefined {
  const extras = [...pairs];
  for (const [key, value] of basePairs) {
    const index = extras.findIndex(([k, v]) => k === key && v === value);
    if (index === -1) return undefined;
    extras.splice(index, 1);
  }
  return extras;
}

// Extra keys must be the backend's params, each at most once and never one the returnUrl already carries.
function areOnlyBackendParams(extras: [string, string][], baseKeys: ReadonlySet<string>): boolean {
  const seen = new Set<string>();
  return extras.every(([key]) => {
    const isFresh = !seen.has(key) && !baseKeys.has(key);
    seen.add(key);
    return isFresh && REDIRECT_MODE_PARAMS.has(key);
  });
}
