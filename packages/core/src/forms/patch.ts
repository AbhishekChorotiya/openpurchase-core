// Values to confirm-body writes (doc 24 section 7). One of the places that reveal sealed values (with `validate.ts` and `projectDefaults` below).
// SECURITY: typed values (highest), visible-field defaults and hidden implicit values are trimmed and normalised;
// empty values are omitted. Every write is re-checked against the write-path policy.
import { markSensitive, revealSensitive, type Sensitive } from "../lib/sensitive.js";
import { SealedValue, type SealedValues } from "./sealed.js";
import { isAllowedWritePath } from "./write-path.js";
import type { CompiledForm, PlannedFieldId, FormWrite } from "./types.js";
import { isBlank, normalizeValue } from "./validate.js";

export interface FormWrites {
  readonly writes: readonly FormWrite[];
  /** Typed values whose id is not a visible field of the compiled form (ignored). Count only. */
  readonly ignoredFields: number;
  /** Writes dropped by the write-path policy. Count only. */
  readonly droppedTargets: number;
}

export interface FormWritesOptions {
  /** True when the intent already carries a root `email`: it is never overwritten. Default false. */
  readonly intentHasEmail?: boolean;
  /** Visible ids the customer emptied on purpose: a blank value for one of them is not refilled from a default. */
  readonly cleared?: ReadonlySet<PlannedFieldId>;
}

/**
 * Chooses typed > defaults > implicit per field (a visible id in `cleared` has no default or implicit value), trims, uppercases countries, fans out to every target of a field and
 * omits blanks. Typed values count only for ids of the visible schema; the rest is counted in `ignoredFields`.
 * A target that fails the write-path policy is dropped and counted.
 */
export function toFormWrites(
  compiled: CompiledForm,
  values?: Sensitive<Readonly<Record<PlannedFieldId, string>>>,
  options: FormWritesOptions = {},
): FormWrites {
  const visibleIds = new Set(compiled.schema.fields.map((field) => field.id));
  const typed = values === undefined ? {} : revealSensitive(values);

  let ignoredFields = 0;
  for (const id of Object.keys(typed)) {
    if (!visibleIds.has(id)) ignoredFields += 1;
  }

  const hasEmail = options.intentHasEmail === true;
  const writes: FormWrite[] = [];
  let droppedTargets = 0;
  for (const [id, targets] of compiled.targets) {
    const kind = compiled.kinds.get(id) ?? "text";
    const typedValue = visibleIds.has(id) ? pick(typed, id) : undefined;
    if (typedValue === undefined && visibleIds.has(id) && options.cleared?.has(id) === true)
      continue;
    const chosen =
      typedValue ?? pickSealed(compiled.defaults, id) ?? pickSealed(compiled.implicit, id);
    if (chosen === undefined) continue;
    const normalized = normalizeValue(kind, markSensitive(chosen));
    if (isBlank(normalized)) continue;
    const sealed = new SealedValue(revealSensitive(normalized));
    for (const target of targets) {
      if (!isAllowedWritePath(target.path, { intentHasEmail: hasEmail })) {
        droppedTargets += 1;
        continue;
      }
      writes.push({ path: target.path, value: sealed });
    }
  }
  return { writes, ignoredFields, droppedTargets };
}

function pick(
  record: Readonly<Record<PlannedFieldId, string>>,
  id: PlannedFieldId,
): string | undefined {
  if (!Object.hasOwn(record, id)) return undefined;
  const value = record[id];
  return value === undefined || value.trim().length === 0 ? undefined : value;
}

function pickSealed(sealed: SealedValues, id: PlannedFieldId): string | undefined {
  const value = sealed.reveal(id);
  return value === undefined || value.trim().length === 0 ? undefined : value;
}

/**
 * The prefilled values of the given visible fields, for the SDK's own form frame (the element shows them and the
 * customer may edit them). Hidden implicit values are never included. SECURITY: the result is `Sensitive`, so only a
 * link that allows it can carry it, and the merchant page never gets it.
 */
export function projectDefaults(
  defaults: SealedValues,
  ids: readonly PlannedFieldId[],
): Sensitive<Readonly<Record<PlannedFieldId, string>>> {
  return markSensitive(
    Object.fromEntries(
      ids.flatMap((id) => {
        const value = defaults.reveal(id);
        return value === undefined ? [] : [[id, value] as const];
      }),
    ),
  );
}
