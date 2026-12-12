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
  readonly allowLocalHttp?: boolean | undefined;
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
    (url) => options.allowLocalHttp === true && isLocalHost(url),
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
  if (url.origin !== base.origin || url.pathname !== base.pathname || url.hash !== base.hash) {
    return undefined;
  }

  const extras = queryPairs(url);
  const baseKeys = new Set<string>();
  for (const [key, value] of queryPairs(base)) {
    baseKeys.add(key);
    const index = extras.findIndex(([k, v]) => k === key && v === value);
    if (index === -1) return undefined;
    extras.splice(index, 1);
  }
  const seen = new Set<string>();
  const isAllowed = extras.every(([key]) => {
    const isFresh = !seen.has(key) && !baseKeys.has(key);
    seen.add(key);
    return isFresh && REDIRECT_MODE_PARAMS.has(key);
  });
  return isAllowed ? url.href : undefined;
}
