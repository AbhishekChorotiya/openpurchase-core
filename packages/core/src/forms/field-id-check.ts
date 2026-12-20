// Backend-bump check for public field ids (ADR-061): derives ids from a recorded backend config (a Superposition
// SDK-config response) and reports every pinned id whose write path moved or disappeared, or whose write path a
// context override sets (the id would then depend on the context). Pure; the caller reads the files.
import { z } from "zod";
import { fieldIdOfTarget, parseTarget } from "./write-path.js";

const PREFIX = "dynamic_fields.";
const SUFFIX = "._confirm_request_write_path";

/** The part of a recorded config response the check reads. A `{ status, body }` capture is unwrapped by the caller. */
const recordedConfigSchema = z.object({
  raw_configs: z.object({
    default_configs: z.record(z.string(), z.unknown()),
    overrides: z.record(z.string(), z.record(z.string(), z.unknown())),
  }),
});

const pinnedFieldIdsSchema = z.record(z.string(), z.object({ path: z.string(), id: z.string() }));

const baseOf = (key: string): string | undefined =>
  key.startsWith(PREFIX) && key.endsWith(SUFFIX)
    ? key.slice(PREFIX.length, key.length - SUFFIX.length)
    : undefined;

export interface FieldIdCheck {
  /** One line per pinned id that moved, vanished or became context-dependent; empty when all are unchanged. */
  readonly problems: readonly string[];
  /** Bases the recording has and the pinned list lacks (card bases excluded); listed, never a failure. */
  readonly added: readonly string[];
}

export function checkPinnedFieldIds(recorded: unknown, pinnedInput: unknown): FieldIdCheck {
  const { raw_configs: raw } = recordedConfigSchema.parse(recorded);
  const pinned = pinnedFieldIdsSchema.parse(pinnedInput);
  const writePaths = new Map<string, unknown>();
  for (const [key, value] of Object.entries(raw.default_configs)) {
    const base = baseOf(key);
    if (base !== undefined) writePaths.set(base, value);
  }
  const overridden = new Set<string>();
  for (const keys of Object.values(raw.overrides)) {
    for (const key of Object.keys(keys)) {
      const base = baseOf(key);
      if (base !== undefined) overridden.add(base);
    }
  }

  const problems: string[] = [];
  for (const [base, { id }] of Object.entries(pinned)) {
    const path = writePaths.get(base);
    if (typeof path !== "string") {
      problems.push(`${base}: no write path any more (was id ${id})`);
      continue;
    }
    const target = parseTarget(path);
    const derived = target === undefined ? undefined : fieldIdOfTarget(target);
    if (derived !== id)
      problems.push(`${base}: write path ${path} gives id ${derived}, pinned ${id}`);
    if (overridden.has(base)) problems.push(`${base}: a context override sets its write path`);
  }
  const added = [...writePaths.keys()].filter(
    (base) => !(base in pinned) && !base.startsWith("card."),
  );
  return { problems, added };
}
