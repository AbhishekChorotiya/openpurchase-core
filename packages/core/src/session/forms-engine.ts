// The session's form engine: adapts E1 (payment methods, intent prefill) and E2 (SDK config) to the pure `forms` layer
// and compiles the extra fields a confirm needs (doc 24). It never blocks or fails a session: E2 missing, late or
// unreadable gives an empty form.
// SECURITY: the raw config (merchant and profile ids) and the prefill (customer PII) are read here and in e2-field-config.ts (which only
// hands the config to the provider) and nowhere else in the session; only counts, field ids, rule ids and kinds are logged (doc 09).
import type { PaymentMethodList } from "../api/readers/payment-method-list.js";
import { findRedirectRow, findWalletRow } from "../api/methods/registry.js";
import {
  type CardNetworksByType,
  type CompiledForm,
  type FieldConfigEvent,
  type FieldConfigProvider,
  type FieldConfigResult,
  type PlannedFieldId,
  type FormDiagnostics,
  type FormRequest,
  type MethodDimensions,
} from "../forms/types.js";
import { isBlank, lookupValue } from "../forms/validate.js";
import { planForm } from "../forms/plan.js";
import { V2_ROWS_DROPPED } from "../field-config/hyperswitch-v2/provider.js";
import { mandateType } from "../field-config/superposition/dimensions.js";
import type { CardFunding } from "../domain/card/card-funding.js";
import type { MethodKind } from "../domain/payment.js";
import type { Sensitive } from "../lib/brand.js";
import type { ClockPort } from "../ports/clock.js";
import { type Logger } from "../telemetry/logger.js";
import { safe } from "../telemetry/safe-string.js";

/** The field whose value decides the state and zip rules. */
export const COUNTRY_FIELD: PlannedFieldId = "billing.address.country";
const DECODE_EVENTS = {
  rule_unknown: "forms.rule_unknown",
  kind_unknown: "forms.kind_unknown",
  target_rejected: "forms.target_rejected",
} as const satisfies Record<FieldConfigEvent["event"], string>;

/**
 * Where the field config comes from. It waits (a schema call waits longer, and for a reload in flight) and gives no
 * provider when none is usable, so the form is empty. Never throws.
 */
export type FieldConfigSource = (options: {
  readonly forSchema: boolean;
}) => Promise<FieldConfigProvider | undefined>;

export interface FormsEngineDeps {
  readonly fieldConfig: FieldConfigSource;
  readonly getList: () => PaymentMethodList | undefined;
  readonly clock: Pick<ClockPort, "now">;
  readonly logger: Logger;
}

interface CompileOptions {
  /** A saved card's funding: only connectors of that type are asked. */
  readonly cardType?: CardFunding | undefined;
  /**
   * For the headless schema and validation calls: the source waits longer, and for a reload that a refresh started,
   * so the answer is not built from the old config.
   */
  readonly forSchema?: boolean;
}

export interface FormsEngine {
  /**
   * Compiles the fields the confirm must still collect. Waits for the field config source; without a usable one
   * (or a list) the form is empty. Never throws for a config problem.
   */
  compile(request: FormRequest, options?: CompileOptions): Promise<CompiledForm>;
  /** A compile after this gives an empty form. Called when the session is destroyed. */
  dispose(): void;
}

export function createFormsEngine(deps: FormsEngineDeps): FormsEngine {
  const { fieldConfig, getList, clock, logger } = deps;
  let isDestroyed = false;
  // A function, so the flag is read again after each await.
  const destroyed = (): boolean => isDestroyed;

  // SECURITY: a failure here (provider, planner) must never fail a confirm; only the exception type is logged.
  const compileOrEmpty = async (
    request: FormRequest,
    options: CompileOptions,
  ): Promise<CompiledForm> => {
    try {
      return await compileForm(request, options);
    } catch (error) {
      logger.log(
        "forms.compile_failed",
        { "exception.type": safe(error instanceof Error ? error.name : typeof error) },
        "WARN",
      );
      return emptyForm(request);
    }
  };

  const compileForm = async (
    request: FormRequest,
    options: CompileOptions,
  ): Promise<CompiledForm> => {
    const startedAt = clock.now();
    const list = getList();
    if (destroyed() || list === undefined || resolveMethod(request, list) === undefined) {
      return emptyForm(request);
    }
    const provider = await fieldConfig({ forSchema: options.forSchema === true });
    if (provider === undefined || destroyed()) return emptyForm(request);
    // The list can change (refresh, terminal status) while E2 is awaited; read it again.
    const current = getList() ?? list;
    const method = resolveMethod(request, current);
    if (method === undefined) return emptyForm(request);
    const { prefill } = current;

    const result = provider.fieldsFor({
      paymentMethod: request.paymentMethod,
      category: request.category,
      kind: method.kind,
      experience: method.experience,
      banks: method.banks,
      dimensions: method.dimensions,
      cardType: options.cardType,
      cardNetworks: networksOf(current),
      countryCandidate: countryCandidate(request, prefill.get(COUNTRY_FIELD)),
      mandateType: request.mandateType,
      currency: current.payment.currency,
      intentHasEmail: current.hasEmail,
    });
    if (!result.isCached) logEvents(logger, result.events);

    const compiled = planForm({
      specs: result.specs,
      paymentMethodType: request.paymentMethod,
      requiresCardFields: request.kind === "card",
      prefill,
      values: request.values,
      dependsOnCountry: COUNTRY_FIELD,
      countryChangesResult: result.isCountrySensitive,
      intentHasEmail: current.hasEmail,
      diagnostics: result.diagnostics,
      shouldForceBillingAddress: request.shouldForceBillingAddress,
    });
    if (!result.isCached) {
      for (const id of compiled.rejectedIds)
        logger.log("forms.target_rejected", { id: safe(id) }, "WARN");
      logCompiled(logger, request.paymentMethod, compiled, clock.now() - startedAt);
    }
    return compiled;
  };

  return {
    compile: (request, options = {}) => compileOrEmpty(request, options),
    dispose() {
      isDestroyed = true;
    },
  };
}

// Built through the planner so it always has every field of a compiled form, whatever the builder adds.
function emptyForm(request: FormRequest): CompiledForm {
  return planForm({
    specs: [],
    paymentMethodType: request.paymentMethod,
    requiresCardFields: request.kind === "card",
    prefill: { get: () => undefined, has: () => false },
    intentHasEmail: false,
    diagnostics: zeroDiagnostics(),
  });
}

interface ResolvedMethod {
  readonly kind: MethodKind;
  readonly dimensions: MethodDimensions | undefined;
  /** The wire `payment_experience` the SDK runs for the method. */
  readonly experience: string | undefined;
  readonly banks: readonly string[];
}

// The registry row of a method that the list offers (its banks come from the list); none for a method the SDK or the
// session does not know, whose form is empty. The card has no row: it needs no dimensions.
function resolveMethod(request: FormRequest, list: PaymentMethodList): ResolvedMethod | undefined {
  const { kind, category, paymentMethod } = request;
  if (kind === "card") return { kind, dimensions: undefined, experience: undefined, banks: [] };
  const row =
    kind === "redirect"
      ? findRedirectRow(category, paymentMethod)
      : kind === "wallet"
        ? findWalletRow(category, paymentMethod)
        : undefined;
  const listed = list.paymentMethods.find(
    (method) => method.category === category && method.type === paymentMethod,
  );
  if (row === undefined || listed === undefined) return undefined;
  return {
    kind: row.kind,
    dimensions: row.dimensions,
    experience: row.wireExperience,
    banks: listed.banks ?? [],
  };
}

function zeroDiagnostics(): FormDiagnostics {
  return { rejectedTargets: 0, droppedRegexes: 0, optionsConflicts: 0, providerCounts: {} };
}

// A typed country wins over the intent's; the first non-blank candidate is the one that is normalised.
function countryCandidate(
  request: FormRequest,
  prefilled: Sensitive<string> | undefined,
): Sensitive<string> | undefined {
  for (const candidate of [
    request.billingCountry,
    lookupValue(request.values, COUNTRY_FIELD),
    prefilled,
  ]) {
    if (candidate !== undefined && !isBlank(candidate)) return candidate;
  }
  return undefined;
}

function networksOf(list: PaymentMethodList): CardNetworksByType {
  const byType = list.cardNetworksByType;
  return {
    credit: Object.hasOwn(byType, "credit") ? byType["credit"] : undefined,
    debit: Object.hasOwn(byType, "debit") ? byType["debit"] : undefined,
  };
}

// SECURITY: ids here are config keys (`billing.address.city`), never values.
function logEvents(logger: Logger, events: FieldConfigResult["events"]): void {
  for (const event of events)
    logger.log(DECODE_EVENTS[event.event], { id: safe(event.id) }, "WARN");
}

function providerCount(diagnostics: FormDiagnostics, name: string): number {
  return Object.hasOwn(diagnostics.providerCounts, name)
    ? (diagnostics.providerCounts[name] ?? 0)
    : 0;
}

// SECURITY: `paymentMethod` is a registry type (a public name), never a value from the page.
function logCompiled(
  logger: Logger,
  paymentMethod: string,
  compiled: CompiledForm,
  durationMs: number,
): void {
  const { diagnostics } = compiled;
  logger.log("forms.schema_compiled", {
    "openpurchase.payment_method.type": safe(paymentMethod),
    field_count: compiled.schema.fields.length,
    duration_ms: durationMs,
    sources: [safe("e2")],
  });
  logger.log("forms.cac_diagnostics", {
    unsupported_conditions: providerCount(diagnostics, "unsupportedConditions"),
    non_regular_dimensions: providerCount(diagnostics, "nonRegularDimensions"),
    options_conflicts: diagnostics.optionsConflicts,
    dropped_countries: providerCount(diagnostics, "droppedCountries"),
    dropped_regexes: diagnostics.droppedRegexes,
    rejected_targets: diagnostics.rejectedTargets,
  });
  // Only the v2 source reports it; a count of rows it could not map, never the paths.
  if (Object.hasOwn(diagnostics.providerCounts, V2_ROWS_DROPPED)) {
    logger.log("forms.v2_rows_dropped", { count: providerCount(diagnostics, V2_ROWS_DROPPED) });
  }
}

/** The mandate dimension of a list's payment (doc 24 §5). */
export function mandateOf(list: PaymentMethodList): "mandate" | "non_mandate" {
  return mandateType(list.payment.kind);
}
