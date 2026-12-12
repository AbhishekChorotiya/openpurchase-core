// Reads a payment's outcome with E5 alone, with no session: for the page the customer returns to.
import { type ClientInfo, type CredentialInput, parseCredential, toOpError } from "../api/index.js";
import type { ClockPort, DevicePort, HttpPort } from "../ports/index.js";
import type { RetrievePaymentResult } from "../public/index.js";
import type { Logger } from "../telemetry/index.js";
import { toResult } from "./confirm.js";
import { createGateway, messagesEn } from "./create-gateway.js";

export interface RetrievePaymentConfig {
  readonly publishableKey: string;
  readonly credential: CredentialInput;
  readonly apiBaseUrl: string;
  readonly locale: string;
  readonly client: Pick<ClientInfo, "version" | "source" | "platform">;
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
  if (!response.ok) {
    const { error } = response;
    if (error.kind === "integration") throw error.error;
    if (error.kind === "reconcile") {
      return { error: toOpError("internal_error", messagesEn, { isRetryable: true }) };
    }
    return { error: error.error };
  }
  const { status, amount, currency } = response.value;
  // No E1 here, so only what E5 returns is known.
  const payment = { id: credential.paymentId, status, amount, currency, kind: "payment" } as const;
  return toResult(payment, response.value, messagesEn);
}
