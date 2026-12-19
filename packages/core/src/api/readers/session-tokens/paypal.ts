// PayPal's entry of E3: the client id and the reader.
import * as z from "zod/mini";

import type { PaypalSessionTokenWire } from "../../wire/session-tokens.js";
import { type ContractReporter, reportSchemaMismatch } from "../../tolerant.js";
import {
  ENTRIES_PATH,
  type EntryReading,
  isFlow,
  readFlow,
  sdkNextActionSchema,
  type SessionTokenEntryBase,
  unavailable,
} from "./session-token-entry.js";

export interface PaypalSessionTokenEntry extends SessionTokenEntryBase {
  readonly wallet: "paypal";
  // The PayPal client id (the backend calls it `session_token`); a public value, not a token.
  readonly clientId: string;
  readonly currency?: string;
  readonly intent?: string;
}

const paypalSchema: z.ZodMiniType<PaypalSessionTokenWire> = z.object({
  connector: z.string(),
  session_token: z.string(),
  sdk_next_action: sdkNextActionSchema,
  currency: z.nullish(z.string()),
  intent: z.nullish(z.string()),
});

export function readPaypal(
  raw: unknown,
  report: ContractReporter,
): EntryReading<PaypalSessionTokenEntry> {
  const parsed = paypalSchema.safeParse(raw);
  if (!parsed.success) {
    reportSchemaMismatch(report, "sessionTokens", parsed.error, ENTRIES_PATH);
    return undefined;
  }
  const { connector, session_token: clientId, currency, intent } = parsed.data;
  const flow = readFlow(parsed.data.sdk_next_action, report);
  if (!isFlow(flow)) return unavailable("paypal", flow, connector);
  if (clientId === "") return unavailable("paypal", "incomplete", connector);
  return {
    entry: {
      wallet: "paypal",
      connector,
      flow,
      clientId,
      ...(currency && { currency }),
      ...(intent && { intent }),
    },
  };
}
