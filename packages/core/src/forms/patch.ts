// Values to confirm-body writes (doc 24 section 7). One of the two places that reveal Sensitive values.
// SECURITY: implicit values (lower) and typed values (higher) are trimmed and normalised; empty values are omitted.
import { markSensitive, revealSensitive, type Sensitive } from "../lib/index.js";
import { isAllowedTarget } from "./decode/target.js";
import type { CompiledForm, FieldId, FormField, FormWrite } from "./types.js";
import { isBlank, normalizeValue } from "./validate.js";

export interface FormWrites {
  readonly writes: readonly FormWrite[];
  /** Typed values whose id is not a field of the compiled form (ignored). Count only. */
  readonly ignoredFields: number;
  /** Writes dropped by the second allowlist check. Count only. */
  readonly droppedTargets: number;
}

/**
 * Merges implicit values (lowest) with typed values (higher), trims, uppercases countries, fans out to every target of
 * a field and omits blanks. Targets are re-checked against the allowlist; a violating write is dropped and counted.
 */
export function toFormWrites(
  compiled: CompiledForm,
  values?: Sensitive<Readonly<Record<FieldId, string>>>,
): FormWrites {
  const kinds = new Map<FieldId, FormField["kind"]>();
  for (const field of compiled.schema.fields) kinds.set(field.id, field.kind);
  const implicit = revealSensitive(compiled.implicit);
  const typed = values === undefined ? {} : revealSensitive(values);

  let ignoredFields = 0;
  for (const id of Object.keys(typed)) {
    if (!compiled.targets.has(id)) ignoredFields += 1;
  }

  const writes: FormWrite[] = [];
  let droppedTargets = 0;
  for (const [id, targets] of compiled.targets) {
    const kind = kinds.get(id) ?? (id.endsWith(".country") ? "country" : "text");
    const chosen = pick(typed, id) ?? pick(implicit, id);
    if (chosen === undefined) continue;
    const value = normalizeValue(kind, markSensitive(chosen));
    if (isBlank(value)) continue;
    for (const target of targets) {
      if (!isAllowedTarget(target.path, { intentHasEmail: false })) {
        droppedTargets += 1;
        continue;
      }
      writes.push({ path: target.path, value });
    }
  }
  return { writes, ignoredFields, droppedTargets };
}

function pick(record: Readonly<Record<FieldId, string>>, id: FieldId): string | undefined {
  if (!Object.hasOwn(record, id)) return undefined;
  const value = record[id];
  return value === undefined || value.trim().length === 0 ? undefined : value;
}
