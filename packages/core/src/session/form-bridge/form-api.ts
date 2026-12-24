// The headless form calls of the session engine: the schema a merchant renders and the check of its values (doc 24 §9).
// They reuse the forms engine's compile, so a call makes no E1 or E2 request of its own.
// SECURITY: values and the country are sealed as soon as they enter; schema and errors hold ids, codes and labels only.
import { CARD_ROW } from "../../api/methods/registry.js";
import type { PaymentMethodList } from "../../api/readers/payment-method-list.js";
import { IntegrationError } from "../../errors/integration-error.js";
import { projectDefaults } from "../../forms/patch.js";
import type { CompiledForm, PlannedFieldId, FieldScope } from "../../forms/form-contracts.js";
import { validateForm } from "../../forms/validate.js";
import type { CardFunding } from "../../domain/card/card-funding.js";
import type { ListedKind } from "../../domain/payment.js";
import { markSensitive, type Sensitive } from "../../lib/brand.js";
import type { SessionState } from "../../public/payment-session.js";
import type { Logger } from "../../telemetry/logger.js";
import { safe } from "../../telemetry/safe-string.js";
import { COUNTRY_FIELD, type FormsEngine, mandateOf } from "./forms-engine.js";
import type { SdkConfigSlot } from "../state/sdk-config-slot.js";

/** The engine's schema: labels are still `{ key?, text }`; `localizeFormSchema` turns it into the public one. */
export type FormApiSchema = CompiledForm["schema"] & {
  /** False when E2 was unavailable or still loading when the schema was built. */
  readonly complete: boolean;
};

export interface FormApiRequest {
  readonly paymentMethodType: string;
  /** ISO 3166-1 alpha-2; read by `formSchema` only. */
  readonly billingCountry?: string;
  readonly savedPaymentMethodId?: string;
}

interface FormProjectionBase {
  /** ISO 3166-1 alpha-2 typed in the frame's country field; the same override rules as `billingCountry`. */
  readonly country?: string;
}

/**
 * What a form frame asks for. `billing` is the address element's form (the card's billing fields); `method` is the
 * form of one registered payment method, for the payment element, and shows billing, shipping and other fields
 * because no other SDK UI collects them.
 */
export type FormProjectionRequest =
  | (FormProjectionBase & { readonly mode: "billing" })
  | (FormProjectionBase & {
      readonly mode: "method";
      /** Backend `payment_method` and SDK type of the method: its registry key. */
      readonly category: string;
      readonly type: string;
    });

/**
 * What the SDK's own form frame renders: engine labels (`localizeProjectionSchema` localizes them) and the prefilled
 * values of the shown fields. Internal to the SDK: it is not on `PaymentSession`, because the defaults are prefill.
 */
export interface FormProjection {
  readonly schema: FormApiSchema;
  /** Prefilled values of the fields in `schema`, by id. SECURITY: `Sensitive`, for a sibling link only. */
  readonly defaults: Sensitive<Readonly<Record<PlannedFieldId, string>>>;
}

/** By field id; ids, codes and rule ids only. */
export type FormApiErrors = Readonly<
  Record<
    PlannedFieldId,
    { readonly code: "field_required" | "field_invalid"; readonly rule?: string }
  >
>;

export interface FormApi {
  /** Never throws for an unavailable method or an ended session: the answer is an empty form. */
  formProjection(request: FormProjectionRequest): Promise<FormProjection>;
  formSchema(request: FormApiRequest): Promise<FormApiSchema>;
  validateForm(
    request: Omit<FormApiRequest, "billingCountry"> & {
      readonly values: Readonly<Record<PlannedFieldId, string>>;
    },
  ): Promise<FormApiErrors>;
}

export interface FormApiDependencies {
  readonly forms: Pick<FormsEngine, "compile">;
  readonly slot: Pick<SdkConfigSlot, "state">;
  readonly getList: () => PaymentMethodList | undefined;
  readonly state: () => SessionState;
  readonly logger: Logger;
}

type Method = "fetchFormSchema" | "validateForm" | "formProjection";

// Fields a mode shows: its own address and contact fields plus the ones that belong to neither address (the customer's
// email-less details such as date of birth), because the frame is their only SDK UI. Shipping fields are shown only for a method form.
const MODE_SCOPES: Record<FormProjectionRequest["mode"], ReadonlySet<FieldScope>> = {
  billing: new Set<FieldScope>(["billing", "other"]),
  // A method form is the only SDK UI of its shipping fields too (the payment element has no other place for them).
  method: new Set<FieldScope>(["billing", "shipping", "other"]),
};

/** A method's registry key and what the list says it is. */
interface MethodKey {
  readonly category: string;
  readonly type: string;
  readonly kind: ListedKind;
}

const COUNTRY_CODE = /^[A-Za-z]{2}$/u;

/** The list, the card type and the method one call compiles for. */
interface FormTarget {
  readonly list: PaymentMethodList;
  readonly cardType: CardFunding | undefined;
  readonly method: MethodKey;
}

// The target of a headless call on a method the list offers; a type or saved method it does not offer throws.
function listedTarget(
  list: PaymentMethodList,
  request: FormApiRequest,
  method: Method,
): FormTarget {
  const listed = list.paymentMethods.find((entry) => entry.type === request.paymentMethodType);
  if (listed === undefined) {
    throw new IntegrationError(
      "unknown_payment_method",
      `${method}(): the payment method type is not available for this session.`,
    );
  }
  const savedId = request.savedPaymentMethodId;
  if (savedId !== undefined && !list.savedPaymentMethods.some((saved) => saved.id === savedId)) {
    throw new IntegrationError(
      "unknown_payment_method",
      `${method}(): the saved payment method is not available for this session.`,
    );
  }
  // A saved card's type narrows the connectors asked; no other method has saved entries.
  return {
    list,
    cardType:
      savedId === undefined || listed.kind !== "card" ? undefined : list.savedFunding.get(savedId),
    method: { category: listed.category, type: listed.type, kind: listed.kind },
  };
}

// The override is a stand-in for a typed country: without a country input there is none to stand in for.
async function compileWithCountry(
  { forms, slot }: Pick<FormApiDependencies, "forms" | "slot">,
  { list, cardType, method }: FormTarget,
  billingCountry: string | undefined,
): Promise<{ compiled: CompiledForm; isOverrideIgnored: boolean }> {
  const compile = (country: string | undefined): Promise<CompiledForm> =>
    forms.compile(
      {
        paymentMethod: method.type,
        category: method.category,
        kind: method.kind,
        mandateType: mandateOf(list),
        billingCountry: country === undefined ? undefined : markSensitive(country),
      },
      { cardType, forSchema: true },
    );
  const compiled = await compile(billingCountry);
  if (
    billingCountry !== undefined &&
    slot.state().status === "ready" &&
    !compiled.schema.fields.some((field) => field.id === COUNTRY_FIELD)
  ) {
    return { compiled: await compile(undefined), isOverrideIgnored: true };
  }
  return { compiled, isOverrideIgnored: false };
}

export function createFormApi(dependencies: FormApiDependencies): FormApi {
  const { forms, slot, getList, state, logger } = dependencies;

  const assertAlive = (method: Method): void => {
    if (state() === "destroyed") {
      throw new IntegrationError("session_destroyed", `${method}(): the session was destroyed.`);
    }
  };
  // An ended session has nothing to fill: its prefill is cleared, so a compile would show hidden fields as empty.
  const hasEnded = (): boolean => state() === "expired" || state() === "completed";

  // What to compile for, or undefined when the answer is an empty form.
  const target = (request: FormApiRequest, method: Method): FormTarget | undefined => {
    assertAlive(method);
    if (hasEnded()) return undefined;
    const list = getList();
    return list === undefined ? undefined : listedTarget(list, request, method);
  };

  const log = (attributes: {
    method: "schema" | "validate" | "projection";
    fieldCount: number;
    errorCount: number;
    isComplete: boolean;
    isCountryOverrideIgnored: boolean;
  }): void => {
    logger.log("forms.api_called", {
      method: safe(attributes.method),
      field_count: attributes.fieldCount,
      error_count: attributes.errorCount,
      is_complete: attributes.isComplete,
      is_country_override_ignored: attributes.isCountryOverrideIgnored,
    });
  };

  return {
    async formProjection(request) {
      assertAlive("formProjection");
      const { country } = request;
      const list = hasEnded() ? undefined : getList();
      // The address element's form is the card's; a method form is the registered method's.
      const key =
        request.mode === "method"
          ? { category: request.category, type: request.type }
          : { category: CARD_ROW.category, type: CARD_ROW.type };
      let projection: FormProjection = {
        schema: emptySchema(key.type),
        defaults: markSensitive({}),
      };
      let isIgnored = false;
      const listed = list?.paymentMethods.find(
        (entry) => entry.type === key.type && entry.category === key.category,
      );
      if (list !== undefined && listed !== undefined) {
        const method: MethodKey = { ...key, kind: listed.kind };
        const override = country !== undefined && COUNTRY_CODE.test(country) ? country : undefined;
        const { compiled, isOverrideIgnored } = await compileWithCountry(
          dependencies,
          { list, cardType: undefined, method },
          override,
        );
        isIgnored = isOverrideIgnored;
        assertAlive("formProjection");
        if (!hasEnded()) {
          const scopes = MODE_SCOPES[request.mode];
          const fields = compiled.schema.fields.filter((field) => scopes.has(field.scope));
          projection = {
            schema: {
              ...compiled.schema,
              complete: slot.state().status === "ready",
              fields,
            },
            defaults: projectDefaults(
              compiled.defaults,
              fields.map((field) => field.id),
            ),
          };
        }
      }
      log({
        method: "projection",
        fieldCount: projection.schema.fields.length,
        errorCount: 0,
        isComplete: projection.schema.complete,
        isCountryOverrideIgnored: isIgnored,
      });
      return projection;
    },

    async formSchema(request) {
      const { billingCountry } = request;
      if (billingCountry !== undefined && !COUNTRY_CODE.test(billingCountry)) {
        throw new IntegrationError(
          "invalid_option",
          "fetchFormSchema(): billingCountry must be a two-letter country code.",
        );
      }
      const found = target(request, "fetchFormSchema");
      let schema = emptySchema(request.paymentMethodType);
      let isIgnored = false;
      if (found !== undefined) {
        const { compiled, isOverrideIgnored } = await compileWithCountry(
          dependencies,
          found,
          billingCountry,
        );
        isIgnored = isOverrideIgnored;
        assertAlive("fetchFormSchema");
        if (!hasEnded()) {
          schema = { ...compiled.schema, complete: slot.state().status === "ready" };
        }
      }
      log({
        method: "schema",
        fieldCount: schema.fields.length,
        errorCount: 0,
        isComplete: schema.complete,
        isCountryOverrideIgnored: isIgnored,
      });
      return schema;
    },

    async validateForm(request) {
      const found = target(request, "validateForm");
      if (found === undefined) return {};
      const values = markSensitive({ ...request.values });
      const compiled = await forms.compile(
        {
          paymentMethod: found.method.type,
          category: found.method.category,
          kind: found.method.kind,
          mandateType: mandateOf(found.list),
          values,
        },
        { cardType: found.cardType, forSchema: true },
      );
      assertAlive("validateForm");
      if (hasEnded()) return {};
      const errors = validateForm(compiled.schema, values, compiled.defaults);
      log({
        method: "validate",
        fieldCount: compiled.schema.fields.length,
        errorCount: errors.length,
        isComplete: slot.state().status === "ready",
        isCountryOverrideIgnored: false,
      });
      return Object.fromEntries(
        errors.map(({ field, code, rule }) => [
          field,
          rule === undefined ? { code } : { code, rule },
        ]),
      );
    },
  };
}

function emptySchema(paymentMethodType: string): FormApiSchema {
  return {
    version: 1,
    paymentMethodType,
    requiresCardFields: paymentMethodType === CARD_ROW.type,
    complete: true,
    fields: [],
  };
}
