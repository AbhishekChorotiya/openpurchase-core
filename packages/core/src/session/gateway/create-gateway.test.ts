// Tests for the gateway the session builds: what a confirm that drops form writes tells telemetry.
import { describe, expect, it } from "vitest";

import { parseCredential } from "../../api/credential.js";
import { SealedValue } from "../../forms/sealed.js";
import { createGateway } from "./create-gateway.js";

interface Logged {
  readonly name: string;
  readonly attributes: unknown;
}

function gatewayWithLog(): { confirm: (form: boolean) => Promise<unknown>; logged: Logged[] } {
  const logged: Logged[] = [];
  const gateway = createGateway({
    publishableKey: "pk_snd_123",
    credential: parseCredential(
      { clientSecret: "pay_123_secret_abc" }, // gitleaks:allow
      { publishableKey: "pk_snd_123" },
    ),
    apiBaseUrl: "https://api.example.test",
    locale: "en",
    client: { version: "0.0.0", source: "hyperswitch-web", platform: "web" },
    ports: {
      http: { send: () => Promise.resolve({ status: 500, headers: {}, body: "{}" }) },
      clock: { now: () => 0, setTimeout: () => 0, clearTimeout: () => undefined },
      device: {
        browserName: () => undefined,
        browserInfo: () => ({
          userAgent: "ua",
          language: "en",
          colorDepth: 24,
          screenHeight: 1,
          screenWidth: 1,
          timeZone: 0,
        }),
      },
    },
    nextId: () => "req-1",
    logger: {
      log: (name, attributes) => {
        logged.push({ name, attributes });
      },
      flush: () => undefined,
      destroy: () => undefined,
    },
  });
  const confirm = (isDropped: boolean): Promise<unknown> =>
    gateway.confirmPayment({
      method: {
        kind: "savedCard",
        paymentToken: "tok_1",
        paymentMethodType: undefined,
        cvc: undefined,
      },
      returnUrl: undefined,
      browserInfo: {
        userAgent: "ua",
        language: "en",
        colorDepth: 24,
        screenHeight: 1,
        screenWidth: 1,
        timeZone: 0,
      },
      intent: { hasMandate: false, hasMandatePayment: false, isGuest: false },
      saveConsent: { isChecked: false, saveSupport: "no" },
      ...(isDropped
        ? { form: [{ path: ["amount"], kind: "text", value: new SealedValue("1") }] }
        : {}),
    });
  return { confirm, logged };
}

describe("createGateway", () => {
  it("logs forms.writes_dropped with the four counts and nothing else", async () => {
    const { confirm, logged } = gatewayWithLog();
    await confirm(true);
    expect(logged).toEqual([
      {
        name: "forms.writes_dropped",
        attributes: { policy: 1, outside_method: 0, blank: 0, clash: 0 },
      },
    ]);
  });

  it("logs nothing when a confirm drops nothing", async () => {
    const { confirm, logged } = gatewayWithLog();
    await confirm(false);
    expect(logged).toEqual([]);
  });
});
