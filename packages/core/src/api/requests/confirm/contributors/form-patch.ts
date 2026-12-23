// Confirm request contributor: the billing, shipping, email and document values collected by the form engine, and the
// sheet's contacts the merchant's `collect` asked for.
import type { FormWrite } from "../../../../forms/types.js";
import { isAllowedWritePath } from "../../../../forms/write-path.js";
import { markSensitive, revealSensitive } from "../../../../lib/brand.js";
import { normalizeValue } from "../../../../forms/validate.js";
import { collectedWrites } from "../collected-writes.js";
import type { ConfirmMethodInput } from "../confirm-request-input.js";
import type { CardFormContext, ConfirmContributor, WriteDrops } from "./contributor.js";

type Path = FormWrite["path"];

// An object or an array: both are keyed by the segment text.
type Container = object;

const isContainer = (value: unknown): value is Container =>
  typeof value === "object" && value !== null;

// A numeric segment indexes an array; a string segment keys an object. A mismatch with an existing container is
// refused (returns false) and nothing is written.
function setPath(target: Record<string, unknown>, path: Path, value: string): boolean {
  let node: Container = target;
  for (let index = 0; index < path.length; index++) {
    const segment = path[index];
    if (segment === undefined) return false;
    if ((typeof segment === "number") !== Array.isArray(node)) return false;
    const key = String(segment);
    if (index === path.length - 1) {
      Reflect.set(node, key, value);
      return true;
    }
    const isNextIndex = typeof path[index + 1] === "number";
    const existing: unknown = Object.hasOwn(node, key) ? Reflect.get(node, key) : undefined;
    if (isContainer(existing)) {
      if (Array.isArray(existing) !== isNextIndex) return false;
      node = existing;
    } else {
      const created: Container = isNextIndex ? [] : {};
      Reflect.set(node, key, created);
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

// A target named `country` is an ISO code whatever the backend called the field (an unknown render type reads as text).
const kindOf = (write: FormWrite): FormWrite["kind"] =>
  write.path[write.path.length - 1] === "country" ? "country" : write.kind;

export interface FormPatchResult {
  readonly body: Record<string, unknown>;
  readonly drops: WriteDrops;
}

// The one place the values are normalised, by the field's kind, and written into the body.
export function patchBody(
  writes: readonly FormWrite[],
  method: ConfirmMethodInput,
  hasEmail: boolean,
): FormPatchResult {
  const body: Record<string, unknown> = {};
  const drops = { policy: 0, outsideMethod: 0, blank: 0, clash: 0 };
  for (const write of writes) {
    // SECURITY: the builder's write-path policy, the single implementation (a second check of the same rules).
    if (!isAllowedWritePath(write.path, { intentHasEmail: hasEmail })) {
      drops.policy += 1;
    } else if (isOutsideSelectedMethod(write.path, method)) {
      drops.outsideMethod += 1;
    } else {
      // SECURITY: customer-typed or prefilled values leave the SDK here, in the confirm body sent to the API.
      const normalised = revealSensitive(
        normalizeValue(kindOf(write), markSensitive(write.value.reveal())),
      );
      if (normalised === "") drops.blank += 1;
      // A write whose shape clashes with an earlier one is skipped; the request is still built.
      else if (!setPath(body, write.path, normalised)) drops.clash += 1;
    }
  }
  return { body, drops };
}

export const formPatchContributor: ConfirmContributor<CardFormContext> = {
  name: "formPatch",
  mergeKeys: ["payment_method_data"],
  build({ input, onDrops }) {
    const written = input.form ?? [];
    const writes = [...written, ...collectedWrites(input.collected, written)];
    if (writes.length === 0) return undefined;
    const { body, drops } = patchBody(writes, input.method, input.intent?.hasEmail === true);
    if (Object.values(drops).some((count) => count > 0)) onDrops?.(drops);
    return Object.keys(body).length > 0 ? body : undefined;
  },
};
