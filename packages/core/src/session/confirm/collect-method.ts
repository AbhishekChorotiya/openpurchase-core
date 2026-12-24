// Collects the payment method a confirm pays with: a new card, or a saved card's security code.
import type { PaymentMethodList } from "../../api/readers/payment-method-list.js";
import type { ConfirmMethodInput } from "../../api/requests/confirm/confirm-request-input.js";
import { toOpError } from "../../api/failures/map-api-failure.js";
import type { RedirectRow } from "../../api/methods/registry.js";
import type { CardDetails } from "../../domain/card/card-details.js";
import type { OpError } from "../../errors/op-error.js";
import type { OpErrorCode } from "../../errors/codes.js";
import { err, ok, type Result } from "../../lib/result.js";
import {
  markSensitive,
  revealSensitive,
  type SecureFieldRef,
  type Sensitive,
} from "../../lib/brand.js";
import type { SavedPaymentMethod } from "../../public/saved-payment-method.js";
import type { FieldErrors, SecureInputProvider, CardParts } from "../../ports/secure-input.js";

export interface CollectContext {
  readonly secureInput: SecureInputProvider | undefined;
  readonly messages: (code: OpErrorCode) => string;
}

export async function collectNewCard(
  flowId: string,
  context: CollectContext,
): Promise<Result<ConfirmMethodInput>> {
  const card = await collectCard(flowId, context);
  return card.ok ? ok({ kind: "newCard", card: card.value }) : card;
}

// The card the mounted card fields hold, for a confirm and for a tokenize alike.
export async function collectCard(
  flowId: string,
  { secureInput, messages }: CollectContext,
): Promise<Result<Sensitive<CardDetails>>> {
  const collected = await secureInput?.collect({
    flowId,
    required: ["cardNumber", "cardExpiry", "cardCvc"],
    optional: ["cardholderName"],
  });
  if (collected === undefined) return internalError(messages);
  if (!collected.ok) return err(toCollectError(collected.error, messages));
  const card = toCardDetails(collected.value);
  return card === undefined ? internalError(messages) : ok(card);
}

// A registry method (a redirect method) has no secure input: nothing is collected from a frame.
export function collectRegistryMethod(row: RedirectRow): Result<ConfirmMethodInput> {
  return ok({ kind: "method", row });
}

export function collectWalletMethod(
  wallet: Omit<Extract<ConfirmMethodInput, { kind: "wallet" }>, "kind">,
): Result<ConfirmMethodInput> {
  // Named, not spread: the flow's other fields (its closures) stay out of the confirm input.
  return ok({
    kind: "wallet",
    row: wallet.row,
    connector: wallet.connector,
    payment: wallet.payment,
  });
}

export async function collectSavedCard(
  flowId: string,
  {
    saved,
    cvcRef,
    list,
  }: {
    readonly saved: SavedPaymentMethod;
    // The security code element of a card that needs one.
    readonly cvcRef: SecureFieldRef | undefined;
    // Says the card's funding type.
    readonly list: PaymentMethodList | undefined;
  },
  { secureInput, messages }: CollectContext,
): Promise<Result<ConfirmMethodInput>> {
  const paymentMethodType = list?.savedFunding.get(saved.id);
  const base = { kind: "savedCard", paymentToken: saved.id, paymentMethodType } as const;
  if (cvcRef === undefined) return ok({ ...base, cvc: undefined });
  const collected = await secureInput?.collect({
    flowId,
    required: ["cardCvc"],
    optional: [],
    bindings: { cardCvc: cvcRef },
  });
  if (collected === undefined) return internalError(messages);
  if (!collected.ok) return err(toCollectError(collected.error, messages));
  const cvc = toCvc(collected.value);
  return cvc === undefined ? internalError(messages) : ok({ ...base, cvc });
}

function internalError(messages: (code: OpErrorCode) => string): Result<never> {
  return err(toOpError("internal_error", messages));
}

// Only the first field error is returned; the elements show their own.
function toCollectError(
  error: FieldErrors | OpError,
  messages: (code: OpErrorCode) => string,
): OpError {
  if ("code" in error) return error;
  const [first] = error;
  if (first === undefined) return toOpError("internal_error", messages);
  return { ...toOpError(first.code, messages), field: first.field };
}

// SECURITY: reveals the collected values only to assemble the typed shape the request builder takes; they are marked again at once.
function toCardDetails(parts: Sensitive<CardParts>): Sensitive<CardDetails> | undefined {
  const { cardNumber, cardExpiry, cardCvc, cardholderName } = revealSensitive(parts);
  if (cardNumber === undefined || cardExpiry === undefined || cardCvc === undefined)
    return undefined;
  return markSensitive({
    number: cardNumber,
    expiryMonth: cardExpiry.month,
    expiryYear: cardExpiry.year,
    cvc: cardCvc,
    ...(cardholderName && { holderName: cardholderName }),
  });
}

// SECURITY: see toCardDetails.
function toCvc(parts: Sensitive<CardParts>): Sensitive<string> | undefined {
  const { cardCvc } = revealSensitive(parts);
  return cardCvc === undefined ? undefined : markSensitive(cardCvc);
}
