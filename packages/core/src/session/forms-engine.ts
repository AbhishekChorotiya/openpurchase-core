// The session's form engine: adapts E1 (payment methods, intent prefill) and E2 (SDK config) to the pure `forms` layer
// and compiles the extra fields a confirm needs (doc 24). It never blocks or fails a session: E2 missing, late or
// unreadable gives an empty form.
// SECURITY: the raw config (merchant and profile ids) and the prefill (customer PII) are read here and nowhere else in
// the session; only counts, field ids, rule ids and kinds are logged (doc 09).
import type { PaymentMethodList } from "../api/readers/payment-method-list.js";
import type { SdkConfig } from "../api/readers/sdk-config.js";
import { findMethodRow } from "../api/methods/registry.js";
import { findWalletRow } from "../api/methods/wallet-registry.js";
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
import { createSuperpositionFieldConfig } from "../field-config/superposition/provider.js";
import { mandateType } from "../field-config/superposition/dimensions.js";
import type { CardFunding } from "../domain/card/card-funding.js";
import type { Sensitive } from "../lib/brand.js";
import type { ClockPort } from "../ports/clock.js";
import { type Logger } from "../telemetry/logger.js";
import { safe } from "../telemetry/safe-string.js";
import type { SdkConfigSlot } from "./sdk-config-slot.js";

/** How long a confirm waits for a late E2 before it goes on without extra fields (doc 24 §5). */
export const E2_WAIT_MS = 1500;
/**
 * How long `getFormSchema` and `validateForm` wait for E2: its own request timeout (10 s) plus a margin. The loader's
 * `FORM_TIMEOUT_MS` (15 s) must stay longer.
 */
export const SCHEMA_WAIT_MS = 11_000;

/** The field whose value decides the state and zip rules. */
export const COUNTRY_FIELD: PlannedFieldId = "billing.address.country";
const DECODE_EVENTS = {
  rule_unknown: "forms.rule_unknown",
  kind_unknown: "forms.kind_unknown",
  target_rejected: "forms.target_rejected",
} as const satisfies Record<FieldConfigEvent["event"], string>;

export interface FormsEngineDeps {
  readonly slot: Pick<SdkConfigSlot, "whenSettled">;
  readonly getList: () => PaymentMethodList | undefined;
  readonly clock: Pick<ClockPort, "now">;
  readonly logger: Logger;
  /**
   * Builds the field-config provider for one E2 config object (a refreshed config is a new object, so a new provider).
   * Defaults to the Superposition provider; tests inject a fake.
   */
  readonly createFieldConfig?: (config: SdkConfig) => FieldConfigProvider;
}

interface CompileOptions {
  /** A saved card's funding: only connectors of that type are asked. */
  readonly cardType?: CardFunding | undefined;
  /**
   * For the headless schema and validation calls: waits `SCHEMA_WAIT_MS` instead of `E2_WAIT_MS`, and for an E2
   * reload that a refresh started, so the answer is not built from the old config.
   */
  readonly forSchema?: boolean;
}

export interface FormsEngine {
  /**
   * Compiles the fields the confirm must still collect. Waits at most `E2_WAIT_MS` for E2 (`SCHEMA_WAIT_MS` with
   * `forSchema`); without a usable config
   * (or list) the form is empty. Never throws for a config problem.
   */
  compile(request: FormRequest, options?: CompileOptions): Promise<CompiledForm>;
  /** Drops the cached providers; a compile after this gives an empty form. Called when the session is destroyed. */
  dispose(): void;
}

export function createFormsEngine(deps: FormsEngineDeps): FormsEngine {
  const { slot, getList, clock, logger } = deps;
  const createFieldConfig = deps.createFieldConfig ?? createSuperpositionFieldConfig;
  let providers = new WeakMap<SdkConfig, FieldConfigProvider>();
  let isDestroyed = false;
  // A function, so the flag is read again after each await.
  const destroyed = (): boolean => isDestroyed;

  const providerFor = (config: SdkConfig): FieldConfigProvider => {
    const existing = providers.get(config);
    if (existing !== undefined) return existing;
    const provider = createFieldConfig(config);
    providers.set(config, provider);
    return provider;
  };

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
    const state = options.forSchema
      ? await slot.whenSettled(SCHEMA_WAIT_MS, { fresh: true })
      : await slot.whenSettled(E2_WAIT_MS);
    if (state.status !== "ready" || destroyed()) return emptyForm(request);
    // The list can change (refresh, terminal status) while E2 is awaited; read it again.
    const current = getList() ?? list;
    const method = resolveMethod(request, current);
    if (method === undefined) return emptyForm(request);
    const provider = providerFor(state.config);
    const { prefill } = current;

    const result = provider.fieldsFor({
      paymentMethod: request.paymentMethod,
      category: request.category,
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
      requiresCardFields: isCard(request),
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
      providers = new WeakMap();
    },
  };
}

// Built through the planner so it always has every field of a compiled form, whatever the builder adds.
function emptyForm(request: FormRequest): CompiledForm {
  return planForm({
    specs: [],
    paymentMethodType: request.paymentMethod,
    requiresCardFields: isCard(request),
    prefill: { get: () => undefined, has: () => false },
    intentHasEmail: false,
    diagnostics: zeroDiagnostics(),
  });
}

const isCard = (request: FormRequest): boolean =>
  request.category === "card" && request.paymentMethod === "card";

interface ResolvedMethod {
  readonly dimensions: MethodDimensions | undefined;
  /** The wire `payment_experience` the SDK runs for the method. */
  readonly experience: string | undefined;
  readonly banks: readonly string[];
}

// The registry row of a method that the list offers (its banks come from the list); none for a method the SDK or the
// session does not know, whose form is empty. The card has no row: it needs no dimensions.
function resolveMethod(request: FormRequest, list: PaymentMethodList): ResolvedMethod | undefined {
  if (isCard(request)) return { dimensions: undefined, experience: undefined, banks: [] };
  const walletRow = findWalletRow(request.category, request.paymentMethod);
  const row =
    request.experience !== undefined && walletRow?.wireExperience === request.experience
      ? walletRow
      : (findMethodRow(request.category, request.paymentMethod) ?? walletRow);
  const listed = list.paymentMethods.find(
    (method) => method.category === request.category && method.type === request.paymentMethod,
  );
  if (row === undefined || listed === undefined) return undefined;
  return {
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
}

/** The mandate dimension of a list's payment (doc 24 §5). */
export function mandateOf(list: PaymentMethodList): "mandate" | "non_mandate" {
  return mandateType(list.payment.kind);
}
