// The v2 field-config provider (ADR-068): the second form source. The v2 payment-method list carries `required_fields`
// per connector entry; a field is shown only when EVERY entry for the method requires its path (the intersection), keyed
// by path. A path the table cannot map is dropped and counted, never sent. SECURITY: config only; `value` (a possible
// prefill, unverified) is never read, so no user or server value reaches a spec.
import type {
  FieldConfigProvider,
  FieldConfigRequest,
  FieldConfigResult,
  FieldSpec,
} from "../../forms/types.js";
import { fieldIdOfTarget } from "../../forms/write-path.js";
import { BARE_EMAIL_PATH, CARD_OWNED_PATHS, EMAIL_PATH, type FieldRow, KEPT_ROWS } from "./rows.js";

/** Provider id; stable. */
const V2_PROVIDER_ID = "hyperswitch-v2";

/** The providerCounts name the engine logs as `forms.v2_rows_dropped`. */
export const V2_ROWS_DROPPED = "v2RowsDropped";

/** One connector entry of the v2 list, reduced to what the provider reads (the session maps the wire row to it). */
export interface V2FormEntry {
  /** Backend `payment_method_type` of the list entry, e.g. `card`. */
  readonly paymentMethod: string;
  /** Backend `payment_method_subtype`, e.g. `credit`. */
  readonly subtype: string;
  /** The `required_field` path of every row, as sent. */
  readonly paths: readonly string[];
}

const normalizedPath = (path: string): string => (path === BARE_EMAIL_PATH ? EMAIL_PATH : path);

const isOwnedByCard = (path: string): boolean => CARD_OWNED_PATHS.has(path);

/** Builds a provider for one list (a refreshed list is a new object, so the caller builds a new provider). */
export function createV2FieldConfig(entries: readonly V2FormEntry[]): FieldConfigProvider {
  return {
    id: V2_PROVIDER_ID,
    fieldsFor(request): FieldConfigResult {
      const matching = request.kind === "card" ? entriesFor(entries, request) : [];
      const dropped = new Set<string>();
      const pathSets = matching.map((entry) => {
        const kept = new Set<string>();
        for (const raw of entry.paths) {
          const path = normalizedPath(raw);
          if (KEPT_ROWS.has(path)) kept.add(path);
          else if (!isOwnedByCard(path)) dropped.add(raw);
        }
        return kept;
      });
      const [first, ...rest] = pathSets;
      const isCommon = (path: string): boolean =>
        first !== undefined && first.has(path) && rest.every((set) => set.has(path));
      return {
        specs: [...KEPT_ROWS]
          .filter(([path]) => isCommon(path))
          .map(([path, row]) => specOf(path, row))
          .sort((a, b) => a.order - b.order),
        diagnostics: {
          rejectedTargets: 0,
          droppedRegexes: 0,
          optionsConflicts: 0,
          providerCounts: { [V2_ROWS_DROPPED]: dropped.size },
        },
        events: [],
        isCached: false,
        isCountrySensitive: false,
      };
    },
  };
}

// A saved card's funding narrows the entries to that subtype (`credit` or `debit`); otherwise every card entry counts.
function entriesFor(
  entries: readonly V2FormEntry[],
  request: FieldConfigRequest,
): readonly V2FormEntry[] {
  return entries.filter(
    (entry) =>
      entry.paymentMethod === request.category &&
      (request.cardType === undefined || entry.subtype === request.cardType),
  );
}

function specOf(path: string, row: FieldRow): FieldSpec {
  const target = { path: path.split(".") };
  return {
    id: fieldIdOfTarget(target),
    target,
    kind: row.kind,
    order: row.order,
    shouldRenderWhenPrefilled: false,
    rules: [{ rule: "required" }, { rule: "max_length", value: row.maxLength }],
    maxLength: row.maxLength,
    autocomplete: row.autocomplete,
    label: { text: row.label },
    layout: row.layout,
  };
}
