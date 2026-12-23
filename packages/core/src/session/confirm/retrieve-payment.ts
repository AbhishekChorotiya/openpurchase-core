// Reads a payment's outcome with E5 alone, with no session: for the page the customer returns to.
import type { ClientInfo } from "../../api/http/api-client.js";
import { type CredentialInput, parseCredential } from "../../api/credential.js";
import type { ClockPort } from "../../ports/clock.js";
import type { DevicePort } from "../../ports/device.js";
import type { HttpPort } from "../../ports/http.js";
import type { RetrievePaymentResult } from "../../public/open-purchase.js";
import type { Logger } from "../../telemetry/logger.js";
import { failureToOpError } from "../../api/failures/failure-outcome.js";
import { createGateway, messagesEn } from "../gateway/create-gateway.js";
import { toConfirmResult } from "./to-confirm-result.js";

export interface RetrievePaymentConfig {
  readonly publishableKey: string;
  readonly credential: CredentialInput;
  readonly apiBaseUrl: string;
  readonly locale: string;
  readonly client: Pick<ClientInfo, "version" | "source" | "platform" | "hostOrigin">;
  readonly ports: {
    readonly http: HttpPort;
    readonly clock: ClockPort;
    readonly device: DevicePort;
  };
  readonly nextId: () => string;
  readonly logger: Logger;
}

// E5 only, never E1: an expired client secret still reads the payment's status. Never cached.
export async function retrievePayment(
  config: RetrievePaymentConfig,
): Promise<RetrievePaymentResult> {
  const credential = parseCredential(config.credential, { publishableKey: config.publishableKey });
  const gateway = createGateway({ ...config, credential });
  const response = await gateway.retrievePayment({ forceSync: true });
  if (!response.ok) return { error: failureToOpError(response.error, messagesEn) };
  const { status, amount, currency } = response.value;
  // No E1 here: the payment method is what E5 returns, and a response that names none gives `payment_failed`.
  const payment = { id: credential.paymentId, status, amount, currency, kind: "payment" } as const;
  return toConfirmResult(payment, response.value, messagesEn, response.value.paymentMethod);
}
