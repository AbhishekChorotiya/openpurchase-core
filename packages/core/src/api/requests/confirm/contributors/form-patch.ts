// Confirm request contributor: the billing, shipping, email and document values collected by the form engine.
import type { FormWrite } from "../../../../forms/index.js";
import { revealSensitive } from "../../../../lib/index.js";
import type { ConfirmContributor } from "./contributor.js";

type Path = FormWrite["path"];

const ADDRESS_KEYS = new Set([
  "first_name",
  "last_name",
  "line1",
  "line2",
  "line3",
  "city",
  "state",
  "zip",
  "country",
]);
const PHONE_KEYS = new Set(["country_code", "number"]);
const DOCUMENT_KEYS = new Set(["document_type", "document_number"]);

// `<root>.address.<key>`, `<root>.phone.<key>` or `<root>.email` (root = billing or shipping).
function isContactTail(tail: Path): boolean {
  const [kind, key] = tail;
  if (tail.length === 1) return kind === "email";
  if (tail.length !== 2 || typeof key !== "string") return false;
  return (kind === "address" && ADDRESS_KEYS.has(key)) || (kind === "phone" && PHONE_KEYS.has(key));
}

// The second allowlist (the engine has the first): no numeric segments, no prototype keys, only known targets.
// Root `email` is accepted only when the intent has none, so a merchant-set email is never overwritten.
function isAllowedFormPath(path: Path, intentHasEmail: boolean): boolean {
  if (!path.every((segment) => typeof segment === "string")) return false;
  const [first, second, ...rest] = path;
  if (first === "email") return path.length === 1 && !intentHasEmail;
  if (first === "shipping") return isContactTail(path.slice(1));
  if (first === "payment_method_data") return second === "billing" && isContactTail(rest);
  if (first === "customer") {
    return path.length === 3 && second === "document_details" && DOCUMENT_KEYS.has(rest[0] ?? "");
  }
  return false;
}

function setPath(target: Record<string, unknown>, path: Path, value: string): void {
  let node = target;
  path.slice(0, -1).forEach((segment) => {
    const key = segment as string;
    const next = Object.hasOwn(node, key) ? node[key] : undefined;
    if (typeof next === "object" && next !== null) {
      node = next as Record<string, unknown>;
    } else {
      const created: Record<string, unknown> = {};
      node[key] = created;
      node = created;
    }
  });
  node[path[path.length - 1] as string] = value;
}

export const formPatchContributor: ConfirmContributor = {
  name: "formPatch",
  mergeKeys: ["payment_method_data"],
  build({ input }) {
    const writes = input.form;
    if (writes === undefined || writes.length === 0) return undefined;
    const hasEmail = input.intent.hasEmail === true;
    const body: Record<string, unknown> = {};
    for (const write of writes) {
      if (!isAllowedFormPath(write.path, hasEmail)) continue;
      // SECURITY: customer-typed or prefilled values leave the SDK here, in the confirm body sent to the API.
      const typed = revealSensitive(write.value).trim();
      if (typed === "") continue;
      const isCountry = write.path[write.path.length - 1] === "country";
      setPath(body, write.path, isCountry ? typed.toUpperCase() : typed);
    }
    return Object.keys(body).length > 0 ? body : undefined;
  },
};
