// Confirm request contributor: the billing, shipping, email and document values collected by the form engine, and the
// sheet's contacts the merchant's `collect` asked for.
import { type FormWrite } from "../../../../forms/types.js";
import { isAllowedWritePath } from "../../../../forms/write-path.js";
import { collectedWrites } from "../collected-writes.js";
import type { ConfirmMethodInput } from "../confirm-request-input.js";
import type { ConfirmContributor } from "./contributor.js";

type Path = FormWrite["path"];

type Container = Record<string, unknown> | unknown[];

const isContainer = (value: unknown): value is Container =>
  typeof value === "object" && value !== null;

// A numeric segment indexes an array; a string segment keys an object. A mismatch with an existing container is
// refused (returns false) and nothing is written.
function setPath(target: Record<string, unknown>, path: Path, value: string): boolean {
  let node: Container = target;
  for (let i = 0; i < path.length; i++) {
    const segment = path[i];
    if (segment === undefined) return false;
    if ((typeof segment === "number") !== Array.isArray(node)) return false;
    const key = String(segment);
    if (i === path.length - 1) {
      (node as Record<string, unknown>)[key] = value;
      return true;
    }
    const isNextIndex = typeof path[i + 1] === "number";
    const existing: unknown = Object.hasOwn(node, key)
      ? (node as Record<string, unknown>)[key]
      : undefined;
    if (isContainer(existing)) {
      if (Array.isArray(existing) !== isNextIndex) return false;
      node = existing;
    } else {
      const created: Container = isNextIndex ? [] : {};
      (node as Record<string, unknown>)[key] = created;
      node = created;
    }
  }
  return false;
}

// Under `payment_method_data` a write is the billing details or a field of the selected method's own variant; a target
// anywhere else (another family or variant, a bare leaf on the family, any key next to a card) belongs to a method the
// customer did not choose and is dropped.
function isOutsideSelectedMethod(path: Path, method: ConfirmMethodInput): boolean {
  const [root, family, variant] = path;
  if (root !== "payment_method_data" || family === "billing") return false;
  return !(
    method.kind === "method" &&
    family === method.row.category &&
    variant === method.row.variant &&
    path.length >= 4
  );
}

export const formPatchContributor: ConfirmContributor = {
  name: "formPatch",
  mergeKeys: ["payment_method_data"],
  build({ input }) {
    const written = input.form ?? [];
    const writes = [...written, ...collectedWrites(input.collected, written)];
    if (writes.length === 0) return undefined;
    const hasEmail = input.intent.hasEmail === true;
    const body: Record<string, unknown> = {};
    for (const write of writes) {
      // SECURITY: the builder's write-path policy, the single implementation (a second check of the same rules).
      if (!isAllowedWritePath(write.path, { intentHasEmail: hasEmail })) continue;
      if (isOutsideSelectedMethod(write.path, input.method)) continue;
      // SECURITY: customer-typed or prefilled values leave the SDK here, in the confirm body sent to the API.
      const typed = write.value.reveal().trim();
      if (typed === "") continue;
      const isCountry = write.path[write.path.length - 1] === "country";
      // A write whose shape clashes with an earlier one is skipped; the request is still built.
      setPath(body, write.path, isCountry ? typed.toUpperCase() : typed);
    }
    return Object.keys(body).length > 0 ? body : undefined;
  },
};
