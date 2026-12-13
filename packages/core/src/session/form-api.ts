// The headless form calls of the session engine: the schema a merchant renders and the check of its values (doc 24 §9).
// They reuse the forms engine's compile, so a call makes no E1 or E2 request of its own.
// SECURITY: values and the country are sealed as soon as they enter; schema and errors hold ids, codes and labels only.
import type { PaymentMethodList } from "../api/readers/payment-method-list.js";
import { IntegrationError } from "../errors/integration-error.js";
import { type CompiledForm, type FieldId } from "../forms/types.js";
import { validateForm } from "../forms/validate.js";
import { markSensitive } from "../lib/sensitive.js";
import type { SessionState } from "../public/payment-session.js";
import { type Logger } from "../telemetry/logger.js";
import { safe } from "../telemetry/safe-string.js";
import { COUNTRY_FIELD, type FormsEngine, mandateOf } from "./forms-engine.js";
import type { SdkConfigSlot } from "./sdk-config-slot.js";

/** The engine's schema: labels are still `{ key?, text }`; `localizeFormSchema` turns it into the public one. */
export type InternalFormSchema = CompiledForm["schema"] & {
  /** False when E2 was unavailable or still loading when the schema was built. */
  readonly complete: boolean;
};

export type InternalFormField = CompiledForm["schema"]["fields"][number];

export interface FormApiRequest {
  readonly paymentMethodType: string;
  /** ISO 3166-1 alpha-2; read by `formSchema` only. */
  readonly billingCountry?: string;
  readonly savedPaymentMethodId?: string;
}

/** By field id; ids, codes and rule ids only. */
export type FormApiErrors = Readonly<
  Record<FieldId, { readonly code: "field_required" | "field_invalid"; readonly rule?: string }>
>;

export interface FormApi {
  formSchema(request: FormApiRequest): Promise<InternalFormSchema>;
  validateForm(
    request: Omit<FormApiRequest, "billingCountry"> & {
      readonly values: Readonly<Record<FieldId, string>>;
    },
  ): Promise<FormApiErrors>;
}

export interface FormApiDeps {
  readonly forms: Pick<FormsEngine, "compile">;
  readonly slot: Pick<SdkConfigSlot, "state">;
  readonly getList: () => PaymentMethodList | undefined;
  readonly state: () => SessionState;
  readonly logger: Logger;
}

type Method = "getFormSchema" | "validateForm";

const COUNTRY_CODE = /^[A-Za-z]{2}$/u;

export function createFormApi(deps: FormApiDeps): FormApi {
  const { forms, slot, getList, state, logger } = deps;

  const assertAlive = (method: Method): void => {
    if (state() === "destroyed") {
      throw new IntegrationError("session_destroyed", `${method}(): the session was destroyed.`);
    }
  };
  // An ended session has nothing to fill: its prefill is cleared, so a compile would show hidden fields as empty.
  const hasEnded = (): boolean => state() === "expired" || state() === "completed";

  // The list and card type to compile for, or undefined when the answer is an empty form.
  const target = (
    request: FormApiRequest,
    method: Method,
  ): { list: PaymentMethodList; cardType: string | undefined } | undefined => {
    assertAlive(method);
    if (hasEnded()) return undefined;
    const list = getList();
    if (list === undefined) return undefined;
    if (!list.paymentMethods.some((listed) => listed.type === request.paymentMethodType)) {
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
    // Only a card has fields.
    if (request.paymentMethodType !== "card") return undefined;
    return {
      list,
      cardType: savedId === undefined ? undefined : list.savedWireTypes.get(savedId),
    };
  };

  const log = (attributes: {
    method: "schema" | "validate";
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
    async formSchema(request) {
      const { billingCountry } = request;
      if (billingCountry !== undefined && !COUNTRY_CODE.test(billingCountry)) {
        throw new IntegrationError(
          "invalid_option",
          "getFormSchema(): billingCountry must be a two-letter country code.",
        );
      }
      const found = target(request, "getFormSchema");
      let schema = emptySchema(request.paymentMethodType);
      let isIgnored = false;
      if (found !== undefined) {
        const compile = (country: string | undefined): Promise<CompiledForm> =>
          forms.compile(
            {
              paymentMethod: "card",
              mandateType: mandateOf(found.list),
              billingCountry: country === undefined ? undefined : markSensitive(country),
            },
            { cardType: found.cardType, forSchema: true },
          );
        let compiled = await compile(billingCountry);
        // The override is a stand-in for a typed country: without a country input there is none to stand in for.
        if (
          billingCountry !== undefined &&
          slot.state().status === "ready" &&
          !compiled.schema.fields.some((field) => field.id === COUNTRY_FIELD)
        ) {
          isIgnored = true;
          compiled = await compile(undefined);
        }
        assertAlive("getFormSchema");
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
        { paymentMethod: "card", mandateType: mandateOf(found.list), values },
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

function emptySchema(paymentMethodType: string): InternalFormSchema {
  return {
    version: 1,
    paymentMethodType,
    requiresSecureCardFields: paymentMethodType === "card",
    complete: true,
    fields: [],
  };
}
