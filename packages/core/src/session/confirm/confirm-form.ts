// The form step of a confirm: compiles the extra fields the chosen method needs, refuses a new method with a field missing or
// invalid before any request, and otherwise gives the values to write (doc 24).
import type { PaymentMethodList } from "../../api/readers/payment-method-list.js";
import { toOpError } from "../../api/failures/map-api-failure.js";
import type { OpErrorCode } from "../../errors/codes.js";
import type { OpError } from "../../errors/op-error.js";
import { toFormWrites } from "../../forms/patch.js";
import type { FormError, FormRequest, PlannedFieldId } from "../../forms/form-contracts.js";
import { validateForm } from "../../forms/validate.js";
import { markSensitive, type Sensitive } from "../../lib/brand.js";
import type { SavedPaymentMethod } from "../../public/saved-payment-method.js";
import type { Logger } from "../../telemetry/logger.js";
import { type FormsEngine, mandateOf } from "../form-bridge/forms-engine.js";

// What a confirm takes for the form.
export interface ConfirmFormValues {
  // SECURITY: customer data; revealed only by the form engine's patch and validate steps.
  readonly values?: Sensitive<Readonly<Record<PlannedFieldId, string>>> | undefined;
  // Visible ids the customer emptied on purpose (ids only): the engine does not refill them from a default.
  readonly cleared?: readonly PlannedFieldId[] | undefined;
  // Called once, before the refusal returns, with every field error in schema order (ids, codes and rule ids; never
  // values) when a new card's form check refuses. Not called for a saved card, a success or a card-field failure.
  // Synchronous: the caller collects the errors and shows them after `confirm` resolves.
  readonly onRefused?: ((errors: readonly FormError[]) => void) | undefined;
}

interface ConfirmFormDependencies {
  readonly forms: FormsEngine;
  readonly logger: Logger;
  readonly messages: (code: OpErrorCode) => string;
  // Text of a form field's failure; the card name keeps the generic `messages` text of the same code.
  readonly formMessages?: ((code: "field_required" | "field_invalid") => string) | undefined;
}

interface ConfirmFormRequest {
  readonly list: PaymentMethodList | undefined;
  // The chosen method, as the field config knows it.
  readonly method: Pick<FormRequest, "paymentMethod" | "category" | "kind">;
  // The saved card being paid with, if one is.
  readonly saved: SavedPaymentMethod | undefined;
  readonly entered: ConfirmFormValues | undefined;
}

// Compiles the form and applies the values. A refusal (enforcement on) is an error; otherwise the writes to send.
export async function compileConfirmForm(
  { forms, logger, messages, formMessages }: ConfirmFormDependencies,
  { list, method, saved, entered }: ConfirmFormRequest,
): Promise<{
  readonly error?: OpError;
  readonly writes: ReturnType<typeof toFormWrites>["writes"];
}> {
  const values = entered?.values;
  const cleared = new Set(entered?.cleared);
  // Nothing is known about the session's methods or intent without a list.
  if (list === undefined) return { writes: [] };
  const compiled = await forms.compile(
    { ...method, mandateType: mandateOf(list), values },
    { cardType: saved === undefined ? undefined : list.savedFunding.get(saved.id) },
  );
  // A new method (a new card or a registry method) with a missing or invalid required field ends with
  // `requires_payment_method` and a `field_required` or `field_invalid` error before any request. A saved card is never refused (its vaulted billing may complete
  // the payment): the unmet count is logged only.
  const isEnforced = saved === undefined;
  if (compiled.missing.length > 0) {
    logger.log("forms.required_unmet", {
      count: compiled.missing.length,
      enforced: isEnforced,
      ...(saved !== undefined && { saved: true }),
    });
  }
  if (isEnforced) {
    const errors = validateForm(
      compiled.schema,
      values ?? markSensitive({}),
      compiled.defaults,
      cleared,
    );
    const [first] = errors;
    if (first !== undefined) {
      entered?.onRefused?.(errors);
      const error = toOpError(first.code, messages);
      return {
        error: {
          ...error,
          message: formMessages?.(first.code) ?? error.message,
          field: first.field,
        },
        writes: [],
      };
    }
  }
  return { writes: toFormWrites(compiled, values, { cleared }).writes };
}
