// Values to confirm-body writes (doc 24 section 7). One of the two places that reveal sealed values.
// SECURITY: typed values (highest), visible-field defaults and hidden implicit values are trimmed and normalised;
// empty values are omitted. Every write is re-checked against the write-path policy.
import { markSensitive, revealSensitive, type Sensitive } from "../lib/sensitive.js";
import { SealedValue, type SealedValues } from "./sealed.js";
import { isAllowedWritePath } from "./write-path.js";
import type { CompiledForm, FieldId, FormField, FormWrite } from "./types.js";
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
}

/**
 * Chooses typed > defaults > implicit per field, trims, uppercases countries, fans out to every target of a field and
 * omits blanks. Typed values count only for ids of the visible schema; the rest is counted in `ignoredFields`.
 * A target that fails the write-path policy is dropped and counted.
 */
export function toFormWrites(
  compiled: CompiledForm,
  values?: Sensitive<Readonly<Record<FieldId, string>>>,
  options: FormWritesOptions = {},
): FormWrites {
  const kinds = new Map<FieldId, FormField["kind"]>();
  for (const field of compiled.schema.fields) kinds.set(field.id, field.kind);
  const typed = values === undefined ? {} : revealSensitive(values);

  let ignoredFields = 0;
  for (const id of Object.keys(typed)) {
    if (!kinds.has(id)) ignoredFields += 1;
  }

  const hasEmail = options.intentHasEmail === true;
  const writes: FormWrite[] = [];
  let droppedTargets = 0;
  for (const [id, targets] of compiled.targets) {
    const kind = kinds.get(id) ?? (id.endsWith(".country") ? "country" : "text");
    const typedValue = kinds.has(id) ? pick(typed, id) : undefined;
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

function pick(record: Readonly<Record<FieldId, string>>, id: FieldId): string | undefined {
  if (!Object.hasOwn(record, id)) return undefined;
  const value = record[id];
  return value === undefined || value.trim().length === 0 ? undefined : value;
}

function pickSealed(sealed: SealedValues, id: FieldId): string | undefined {
  const value = sealed.reveal(id);
  return value === undefined || value.trim().length === 0 ? undefined : value;
}
