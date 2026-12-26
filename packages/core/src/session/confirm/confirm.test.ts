// Tests for runConfirm: guards, the happy path, declines and the reconcile retry.
import { describe, expect, it } from "vitest";

import type { ApiFailure } from "../../api/failures/map-api-failure.js";
import { GOOGLE_PAY_ROW } from "../../api/methods/registry.js";
import type { PaymentMethodList } from "../../api/readers/payment-method-list.js";
import type { PaymentsGateway } from "../../api/gateway/payments.js";
import type { PaymentUpdate } from "../../api/readers/payment.js";
import { SensitiveIntentPrefill } from "../../api/readers/intent-prefill.js";
import { readSdkConfig } from "../../api/readers/sdk-config.js";
// The recorded fixture is test data of the forms layer, not part of its public surface.
import fixture from "../../field-config/superposition/sdk-config-card.fixtures.json" with { type: "json" };
import type { PaymentSummary } from "../../domain/payment.js";
import { prefillOf, spec, ZERO_DIAGNOSTICS } from "../../forms/forms.fixtures.js";
import { planForm } from "../../forms/plan.js";
import { IntegrationError } from "../../errors/integration-error.js";
import type { OpError } from "../../errors/op-error.js";
import { err, ok, type Result } from "../../lib/result.js";
import { markSensitive, type Sensitive, toSecureFieldRef } from "../../lib/brand.js";
import type { ClockPort } from "../../ports/clock.js";
import type { DevicePort } from "../../ports/device.js";
import type { NextActionHost } from "../../ports/next-action-host.js";
import type { SavedPaymentMethod } from "../../public/saved-payment-method.js";
import type { Logger } from "../../telemetry/logger.js";
import { type ConfirmDependencies, runConfirm, type WalletConfirm } from "./confirm.js";
import { createFormsEngine, type FormsEngine } from "../form-bridge/forms-engine.js";
import { createE2FieldConfig } from "../form-bridge/field-config-source.js";
import type {
  CollectRequest,
  FieldErrors,
  SecureInputProvider,
  CardParts,
} from "../../ports/secure-input.js";
import type { SessionFlowEvent } from "../state/session-table.js";
import { fakeStartGate } from "../state/start-gate.fixtures.js";
import type { ReadableStore } from "../state/snapshot-store.js";
import type { SessionSnapshot } from "../state/snapshot.js";

const messages = (code: string): string => `msg:${code}`;

const CARD: Sensitive<CardParts> = markSensitive({
  cardNumber: "4242424242424242",
  cardExpiry: { month: "12", year: "30" },
  cardCvc: "123",
});

const BASE_PAYMENT: PaymentSummary = {
  id: "pay_123",
  status: "requires_confirmation",
  amount: 1000,
  kind: "payment",
  returnUrl: "https://merchant.test/return",
};

const BROWSER_INFO = {
  userAgent: "fake-agent",
  language: "en",
  colorDepth: 24,
  screenHeight: 900,
  screenWidth: 1440,
  timeZone: 0,
};

function fakeSnapshot(
  state: SessionSnapshot["state"],
  payment: PaymentSummary,
  savedPaymentMethods: readonly SavedPaymentMethod[],
  paymentMethods: SessionSnapshot["paymentMethods"] = [],
): ReadableStore<SessionSnapshot> {
  const snapshot: SessionSnapshot = {
    id: payment.id,
    state,
    payment,
    paymentMethods,
    savedPaymentMethods,
  };
  return { getState: () => snapshot, subscribe: () => () => undefined };
}

function fakeSecureInput(
  result: Result<Sensitive<CardParts>, FieldErrors | OpError>,
): SecureInputProvider {
  return { collect: () => Promise.resolve(result) };
}

function fakeDevice(): DevicePort {
  return { browserName: () => "fake-browser", browserInfo: () => BROWSER_INFO };
}

// Calls short timers back immediately (retry's backoff never really waits); the confirm deadline never fires.
function fakeClock(): ClockPort {
  return {
    now: () => 0,
    setTimeout: (callback, ms) => {
      if (ms < 60_000) callback();
      return 0;
    },
    clearTimeout: () => undefined,
  };
}

function fakeLogger(): { logger: Logger; names: string[] } {
  const names: string[] = [];
  return {
    logger: {
      log: (name) => {
        names.push(name);
      },
      flush: () => undefined,
      destroy: () => undefined,
    },
    names,
  };
}

function uncalledGateway(): PaymentsGateway {
  return {
    loadPaymentMethodList: () => {
      throw new Error("loadPaymentMethodList must not be called by confirm");
    },
    confirmPayment: () => {
      throw new Error("confirmPayment must not be called");
    },
    retrievePayment: () => {
      throw new Error("retrievePayment must not be called");
    },
    authenticate3ds: () => {
      throw new Error("authenticate3ds must not be called");
    },
    completeAuthorize: () => {
      throw new Error("completeAuthorize must not be called");
    },
    pollStatus: () => {
      throw new Error("pollStatus must not be called");
    },
    loadSdkConfig: () => {
      throw new Error("loadSdkConfig must not be called by confirm");
    },
    loadSessionTokens: () => {
      throw new Error("loadSessionTokens must not be called by confirm");
    },
    postSessionTokens: () => {
      throw new Error("postSessionTokens must not be called by confirm");
    },
  };
}

function stubGateway(overrides: {
  readonly confirmPayment?: PaymentsGateway["confirmPayment"];
  readonly retrievePayment?: PaymentsGateway["retrievePayment"];
}): {
  gateway: PaymentsGateway;
  confirmCalls: Parameters<PaymentsGateway["confirmPayment"]>[0][];
  retrieveCalls: Parameters<PaymentsGateway["retrievePayment"]>[0][];
  retrieveSignals: (AbortSignal | undefined)[];
} {
  const confirmCalls: Parameters<PaymentsGateway["confirmPayment"]>[0][] = [];
  const retrieveCalls: Parameters<PaymentsGateway["retrievePayment"]>[0][] = [];
  const retrieveSignals: (AbortSignal | undefined)[] = [];
  return {
    gateway: {
      loadPaymentMethodList: () => {
        throw new Error("loadPaymentMethodList must not be called by confirm");
      },
      confirmPayment: (input) => {
        confirmCalls.push(input);
        return overrides.confirmPayment?.(input) ?? Promise.reject(new Error("not stubbed"));
      },
      retrievePayment: (options, callOptions) => {
        retrieveCalls.push(options);
        retrieveSignals.push(callOptions?.signal);
        return overrides.retrievePayment?.(options) ?? Promise.reject(new Error("not stubbed"));
      },
      authenticate3ds: () => {
        throw new Error("authenticate3ds must not be called");
      },
      completeAuthorize: () => {
        throw new Error("completeAuthorize must not be called");
      },
      pollStatus: () => {
        throw new Error("pollStatus must not be called");
      },
      loadSdkConfig: () => {
        throw new Error("loadSdkConfig must not be called by confirm");
      },
      loadSessionTokens: () => {
        throw new Error("loadSessionTokens must not be called by confirm");
      },
      postSessionTokens: () => {
        throw new Error("postSessionTokens must not be called by confirm");
      },
    },
    confirmCalls,
    retrieveCalls,
    retrieveSignals,
  };
}

const unusedHost: NextActionHost = {
  navigate: () => Promise.reject(new Error("navigate must not be called")),
  runDdc: () => Promise.reject(new Error("runDdc must not be called")),
  runThreeDsMethod: () => Promise.reject(new Error("runThreeDsMethod must not be called")),
  runAuthorize: () => Promise.reject(new Error("runAuthorize must not be called")),
};

function confirmDependencies(options: {
  readonly gateway: PaymentsGateway;
  readonly secureInput: SecureInputProvider | undefined;
  readonly state?: SessionSnapshot["state"];
  readonly payment?: PaymentSummary;
  readonly saved?: readonly SavedPaymentMethod[];
  readonly list?: Partial<PaymentMethodList>;
  // What the snapshot lists; defaults to none.
  readonly methods?: SessionSnapshot["paymentMethods"];
  readonly isRefreshing?: boolean;
  // The method category of the session's earlier confirm.
  readonly lastCategory?: string;
  // A wallet sheet is open (occupied) in the session.
  readonly isSheetOpen?: boolean;
}): { dependencies: ConfirmDependencies; events: SessionFlowEvent[]; logNames: string[] } {
  const events: SessionFlowEvent[] = [];
  const { logger, names: logNames } = fakeLogger();
  const getList = (): PaymentMethodList | undefined =>
    options.list && {
      payment: BASE_PAYMENT,
      paymentMethods: [],
      savedPaymentMethods: options.saved ?? [],
      savedFunding: new Map(),
      cardNetworksByType: {},
      prefill: new SensitiveIntentPrefill(),
      hasEmail: false,
      intent: { hasMandate: false, hasMandatePayment: false, isGuest: false },
      ...options.list,
    };
  const dependencies: ConfirmDependencies = {
    snapshot: fakeSnapshot(
      options.state ?? "ready",
      options.payment ?? BASE_PAYMENT,
      options.saved ?? [],
      options.methods,
    ),
    send: (event) => {
      events.push(event);
    },
    gateway: options.gateway,
    getList,
    forms: createFormsEngine({
      fieldConfig: createE2FieldConfig({
        slot: { whenSettled: () => Promise.resolve({ status: "unavailable", reason: "test" }) },
      }),
      getList,
      clock: fakeClock(),
      logger,
    }),
    gate: fakeStartGate(
      () => (options.isRefreshing === true ? "refreshing" : (options.state ?? "ready")),
      events,
      { isOccupied: () => options.isSheetOpen === true, subscribe: () => () => undefined },
    ),
    lastConfirm: { category: options.lastCategory },
    nextId: () => "flow-1",
    secureInput: options.secureInput,
    device: fakeDevice(),
    clock: fakeClock(),
    messages,
    logger,
    host: unusedHost,
    signal: new AbortController().signal,
    // Not about enforcement.
  };
  return { dependencies, events, logNames };
}

describe("runConfirm", () => {
  describe("guards", () => {
    it("throws flow_in_progress and sends no flow event when the session is busy", async () => {
      const { dependencies, events } = confirmDependencies({
        gateway: uncalledGateway(),
        secureInput: fakeSecureInput(ok(CARD)),
        state: "busy",
      });
      await expect(runConfirm(dependencies)).rejects.toMatchObject({
        name: "IntegrationError",
        code: "flow_in_progress",
      });
      expect(events).toEqual([]);
    });

    it("throws session_destroyed and sends no flow event when the session was destroyed", async () => {
      const { dependencies, events } = confirmDependencies({
        gateway: uncalledGateway(),
        secureInput: fakeSecureInput(ok(CARD)),
        state: "destroyed",
      });
      await expect(runConfirm(dependencies)).rejects.toMatchObject({
        name: "IntegrationError",
        code: "session_destroyed",
      });
      expect(events).toEqual([]);
    });

    it("returns expired without calling the gateway when the session already expired", async () => {
      const { dependencies } = confirmDependencies({
        gateway: uncalledGateway(),
        secureInput: fakeSecureInput(ok(CARD)),
        state: "expired",
      });
      const result = await runConfirm(dependencies);
      expect(result).toMatchObject({ status: "expired", payment: BASE_PAYMENT });
      expect(result.error?.code).toBe("session_expired");
    });

    it("returns the stored result again without calling the gateway when already completed", async () => {
      const completedPayment: PaymentSummary = { ...BASE_PAYMENT, status: "succeeded" };
      const { dependencies } = confirmDependencies({
        gateway: uncalledGateway(),
        secureInput: fakeSecureInput(ok(CARD)),
        state: "completed",
        payment: completedPayment,
      });
      const result = await runConfirm(dependencies);
      expect(result).toEqual({ status: "succeeded", payment: completedPayment });
    });

    it.each([
      { lastCategory: "card", code: "card_declined" },
      { lastCategory: "bank_redirect", code: "payment_failed" },
      { lastCategory: undefined, code: "payment_failed" },
    ])(
      "answers a repeated confirm of a failed payment with $code after a $lastCategory confirm",
      async ({ lastCategory, code }) => {
        const failedPayment: PaymentSummary = { ...BASE_PAYMENT, status: "failed" };
        const { dependencies } = confirmDependencies({
          gateway: uncalledGateway(),
          secureInput: fakeSecureInput(ok(CARD)),
          state: "completed",
          payment: failedPayment,
          ...(lastCategory !== undefined && { lastCategory }),
        });
        const result = await runConfirm(dependencies);
        expect(result).toMatchObject({ status: "failed", error: { code } });
        expect(dependencies.lastConfirm.category).toBe(lastCategory);
      },
    );

    it("remembers the category of a started confirm, and a refused one leaves it", async () => {
      const update: PaymentUpdate = { status: "succeeded", amount: 1000, currency: "usd" };
      const { gateway } = stubGateway({ confirmPayment: () => Promise.resolve(ok(update)) });
      const { dependencies } = confirmDependencies({
        gateway,
        secureInput: fakeSecureInput(ok(CARD)),
      });
      await runConfirm(dependencies);
      expect(dependencies.lastConfirm.category).toBe("card");
      const busy = confirmDependencies({
        gateway,
        secureInput: fakeSecureInput(ok(CARD)),
        state: "busy",
        lastCategory: "card",
      });
      await expect(
        runConfirm(busy.dependencies, {
          paymentMethod: { category: "bank_redirect", type: "ideal" },
        }),
      ).rejects.toMatchObject({ code: "flow_in_progress" });
      expect(busy.dependencies.lastConfirm.category).toBe("card");
    });

    it("throws unknown_payment_method when no secureInput is mounted", async () => {
      const { dependencies } = confirmDependencies({
        gateway: uncalledGateway(),
        secureInput: undefined,
      });
      await expect(runConfirm(dependencies)).rejects.toMatchObject({
        name: "IntegrationError",
        code: "unknown_payment_method",
      });
    });
  });

  describe("precondition order", () => {
    const unknownSelection = { paymentMethod: { savedPaymentMethodId: "gone" } };
    const savedExpiredNoCvc: SavedPaymentMethod = {
      id: "tok_1",
      type: "card",
      card: { last4: "4242", expiryMonth: 1, expiryYear: 2020, isExpired: true },
      isDefault: false,
      requiresCvc: true,
    };

    describe("with a wallet sheet open", () => {
      const open = {
        gateway: uncalledGateway(),
        secureInput: undefined,
        isSheetOpen: true,
      } as const;

      it("throws flow_in_progress in a ready session", async () => {
        const { dependencies, events } = confirmDependencies(open);
        await expect(runConfirm(dependencies)).rejects.toMatchObject({ code: "flow_in_progress" });
        expect(events).toEqual([]);
      });

      it("answers an ended session with its own result, not flow_in_progress", async () => {
        await expect(
          runConfirm(confirmDependencies({ ...open, state: "destroyed" }).dependencies),
        ).rejects.toMatchObject({
          code: "session_destroyed",
        });
        const expired = await runConfirm(
          confirmDependencies({ ...open, state: "expired" }).dependencies,
        );
        expect(expired).toMatchObject({ status: "expired", payment: BASE_PAYMENT });
        const payment: PaymentSummary = { ...BASE_PAYMENT, status: "succeeded" };
        expect(
          await runConfirm(
            confirmDependencies({ ...open, state: "completed", payment }).dependencies,
          ),
        ).toEqual({
          status: "succeeded",
          payment,
        });
      });
    });

    it("reports an open refresh as flow_in_progress before the destroyed state", async () => {
      const { dependencies } = confirmDependencies({
        gateway: uncalledGateway(),
        secureInput: undefined,
        state: "destroyed",
        isRefreshing: true,
      });
      await expect(runConfirm(dependencies)).rejects.toMatchObject({ code: "flow_in_progress" });
    });

    it("returns expired before it validates the saved selection", async () => {
      const { dependencies, events } = confirmDependencies({
        gateway: uncalledGateway(),
        secureInput: undefined,
        state: "expired",
      });
      const result = await runConfirm(dependencies, unknownSelection);
      expect(result).toMatchObject({ status: "expired", error: { code: "session_expired" } });
      expect(events).toEqual([]);
    });

    it("returns the completed result before it validates the saved selection", async () => {
      const completedPayment: PaymentSummary = { ...BASE_PAYMENT, status: "succeeded" };
      const { dependencies } = confirmDependencies({
        gateway: uncalledGateway(),
        secureInput: undefined,
        state: "completed",
        payment: completedPayment,
      });
      const result = await runConfirm(dependencies, unknownSelection);
      expect(result).toEqual({ status: "succeeded", payment: completedPayment });
    });

    it("reports an expired saved card before a missing CVC element", async () => {
      const { dependencies, events } = confirmDependencies({
        gateway: uncalledGateway(),
        secureInput: undefined,
        saved: [savedExpiredNoCvc],
      });
      const result = await runConfirm(dependencies, {
        paymentMethod: { savedPaymentMethodId: "tok_1" },
      });
      expect(result).toMatchObject({
        status: "requires_payment_method",
        error: { code: "payment_method_unavailable" },
      });
      expect(events).toEqual([]);
    });

    it("throws the unknown-id message for a selection the snapshot lacks", async () => {
      const { dependencies } = confirmDependencies({
        gateway: uncalledGateway(),
        secureInput: undefined,
      });
      await expect(runConfirm(dependencies, unknownSelection)).rejects.toThrow(
        "confirm(): no saved payment method has that id in this session.",
      );
    });
  });

  describe("flow events and outcome logs", () => {
    const failure: ApiFailure = {
      kind: "error",
      error: {
        type: "payment_error",
        code: "payment_failed",
        message: "msg:payment_failed",
        isRetryable: false,
      },
    };

    it("logs payment.confirm.failed at WARN with the error code and no completion", async () => {
      const { gateway } = stubGateway({ confirmPayment: () => Promise.resolve(err(failure)) });
      const { dependencies } = confirmDependencies({
        gateway,
        secureInput: fakeSecureInput(ok(CARD)),
      });
      const calls: { name: string; fields: unknown; level: unknown }[] = [];
      const logged: ConfirmDependencies = {
        ...dependencies,
        logger: {
          ...dependencies.logger,
          log: (name, fields, level) => {
            calls.push({ name, fields, level });
          },
        },
      };

      await runConfirm(logged);

      expect(calls.map((call) => call.name)).toEqual([
        "payment.confirm.started",
        "payment.confirm.failed",
      ]);
      expect(calls[0]?.fields).toMatchObject({ trigger: "headless" });
      expect(calls[1]?.level).toBe("WARN");
      expect(calls[1]?.fields).toMatchObject({ duration_ms: 0 });
    });

    it("ends the flow with the closed payment when session_expired arrives on a terminal status", async () => {
      const expired: ApiFailure = {
        kind: "error",
        error: {
          type: "session_error",
          code: "session_expired",
          message: "msg:session_expired",
          isRetryable: false,
        },
      };
      const { gateway } = stubGateway({ confirmPayment: () => Promise.resolve(err(expired)) });
      const terminal: PaymentSummary = { ...BASE_PAYMENT, status: "succeeded" };
      const { dependencies, events } = confirmDependencies({
        gateway,
        secureInput: fakeSecureInput(ok(CARD)),
        payment: terminal,
      });

      const result = await runConfirm(dependencies);

      expect(result.status).toBe("expired");
      expect(events).toEqual([{ type: "flow.start" }, { type: "flow.end", ended: terminal }]);
    });

    it("maps a reconcile failure to unknown + payment_outcome_unknown", async () => {
      const { gateway } = stubGateway({
        confirmPayment: () => Promise.resolve(err({ kind: "reconcile", backendCode: "IR_14" })),
        retrievePayment: () => Promise.resolve(err({ kind: "reconcile", backendCode: "IR_14" })),
      });
      const { dependencies } = confirmDependencies({
        gateway,
        secureInput: fakeSecureInput(ok(CARD)),
      });
      const result = await runConfirm(dependencies);
      expect(result).toMatchObject({
        status: "unknown",
        error: { code: "payment_outcome_unknown" },
      });
    });
  });

  describe("happy path", () => {
    it("confirms with the collected card, the override return url and the device's browser info", async () => {
      const update: PaymentUpdate = { status: "succeeded", amount: 1000, currency: "usd" };
      const { gateway, confirmCalls } = stubGateway({
        confirmPayment: () => Promise.resolve(ok(update)),
      });
      const { dependencies } = confirmDependencies({
        gateway,
        secureInput: fakeSecureInput(ok(CARD)),
      });

      await runConfirm(dependencies, { returnUrl: "https://merchant.test/custom-return" });

      expect(confirmCalls).toEqual([
        {
          method: {
            kind: "newCard",
            card: markSensitive({
              number: "4242424242424242",
              expiryMonth: "12",
              expiryYear: "30",
              cvc: "123",
            }),
          },
          returnUrl: "https://merchant.test/custom-return",
          browserInfo: BROWSER_INFO,
          intent: {
            hasMandate: false,
            hasMandatePayment: false,
            isGuest: false,
            hasEmail: false,
          },
          saveConsent: { isChecked: false, saveSupport: "no" },
        },
      ]);
    });

    it("falls back to payment.returnUrl when options.returnUrl is not given", async () => {
      const update: PaymentUpdate = { status: "succeeded", amount: 1000, currency: "usd" };
      const { gateway, confirmCalls } = stubGateway({
        confirmPayment: () => Promise.resolve(ok(update)),
      });
      const { dependencies } = confirmDependencies({
        gateway,
        secureInput: fakeSecureInput(ok(CARD)),
      });

      await runConfirm(dependencies);

      expect(confirmCalls[0]?.returnUrl).toBe(BASE_PAYMENT.returnUrl);
    });

    it("maps a succeeded status to succeeded", async () => {
      const update: PaymentUpdate = { status: "succeeded", amount: 1000, currency: "usd" };
      const { gateway } = stubGateway({ confirmPayment: () => Promise.resolve(ok(update)) });
      const { dependencies } = confirmDependencies({
        gateway,
        secureInput: fakeSecureInput(ok(CARD)),
      });

      const result = await runConfirm(dependencies);

      expect(result).toEqual({
        status: "succeeded",
        payment: { ...BASE_PAYMENT, status: "succeeded", amount: 1000, currency: "usd" },
      });
    });

    it("maps a requires_capture status to requires_capture", async () => {
      const update: PaymentUpdate = { status: "requires_capture", amount: 1000, currency: "usd" };
      const { gateway } = stubGateway({ confirmPayment: () => Promise.resolve(ok(update)) });
      const { dependencies } = confirmDependencies({
        gateway,
        secureInput: fakeSecureInput(ok(CARD)),
      });

      const result = await runConfirm(dependencies);

      expect(result).toMatchObject({ status: "requires_capture" });
      expect(result.error).toBeUndefined();
    });

    it("maps a processing status to processing", async () => {
      const update: PaymentUpdate = { status: "processing", amount: 1000, currency: "usd" };
      const { gateway } = stubGateway({ confirmPayment: () => Promise.resolve(ok(update)) });
      const { dependencies } = confirmDependencies({
        gateway,
        secureInput: fakeSecureInput(ok(CARD)),
      });

      const result = await runConfirm(dependencies);

      expect(result).toMatchObject({ status: "processing" });
      expect(result.error).toBeUndefined();
    });

    it("sends flow.start then flow.end, and logs the confirm start and completion", async () => {
      const update: PaymentUpdate = { status: "succeeded", amount: 1000, currency: "usd" };
      const { gateway } = stubGateway({ confirmPayment: () => Promise.resolve(ok(update)) });
      const { dependencies, events, logNames } = confirmDependencies({
        gateway,
        secureInput: fakeSecureInput(ok(CARD)),
      });

      await runConfirm(dependencies);

      expect(events).toEqual([
        { type: "flow.start" },
        {
          type: "flow.end",
          ended: { ...BASE_PAYMENT, status: "succeeded", amount: 1000, currency: "usd" },
        },
      ]);
      expect(logNames).toEqual(["payment.confirm.started", "payment.confirm.completed"]);
    });
  });

  describe("collect failures", () => {
    it("returns requires_payment_method without calling the gateway, but still ends the flow", async () => {
      const collectError: OpError = {
        type: "validation_error",
        code: "card_number_incomplete",
        message: "msg:card_number_incomplete",
        isRetryable: false,
      };
      const { dependencies, events } = confirmDependencies({
        gateway: uncalledGateway(),
        secureInput: fakeSecureInput(err(collectError)),
      });

      const result = await runConfirm(dependencies);

      expect(result).toEqual({
        status: "requires_payment_method",
        payment: BASE_PAYMENT,
        error: collectError,
      });
      expect(events).toEqual([{ type: "flow.start" }, { type: "flow.end", ended: BASE_PAYMENT }]);
    });

    it("records the chosen category once the request is sent", async () => {
      const update: PaymentUpdate = { status: "succeeded", amount: 1000, currency: "usd" };
      const { gateway } = stubGateway({ confirmPayment: () => Promise.resolve(ok(update)) });
      const { dependencies } = confirmDependencies({
        gateway,
        secureInput: fakeSecureInput(ok(CARD)),
        lastCategory: "bank_redirect",
      });
      await runConfirm(dependencies);
      expect(dependencies.lastConfirm.category).toBe("card");
    });

    it("leaves the previous category when the confirm stops before the request is sent", async () => {
      const collectError: OpError = {
        type: "validation_error",
        code: "card_number_incomplete",
        message: "msg:card_number_incomplete",
        isRetryable: false,
      };
      const { dependencies } = confirmDependencies({
        gateway: uncalledGateway(),
        secureInput: fakeSecureInput(err(collectError)),
        lastCategory: "bank_redirect",
      });
      await runConfirm(dependencies);
      expect(dependencies.lastConfirm.category).toBe("bank_redirect");
    });
  });

  describe("declines", () => {
    it("maps a failed status to failed + card_declined, carrying over the decline message and code", async () => {
      const update: PaymentUpdate = {
        status: "failed",
        amount: 1000,
        currency: "usd",
        declineCode: "do_not_honor",
        declineMessage: "Your card was declined.",
      };
      const { gateway } = stubGateway({ confirmPayment: () => Promise.resolve(ok(update)) });
      const { dependencies } = confirmDependencies({
        gateway,
        secureInput: fakeSecureInput(ok(CARD)),
      });

      const result = await runConfirm(dependencies);

      expect(result).toMatchObject({
        status: "failed",
        error: {
          code: "card_declined",
          declineCode: "do_not_honor",
          message: "Your card was declined.",
        },
      });
    });
  });

  describe("declines by payment method", () => {
    const failed: PaymentUpdate = {
      status: "failed",
      amount: 1000,
      currency: "usd",
      declineCode: "UE_9000",
      declineMessage: "Declined.",
    };
    const ideal = {
      type: "ideal",
      category: "bank_redirect",
      kind: "redirect",
      saveSupport: "no",
      experience: ["redirect"],
    } as const;

    it("maps a failed bank redirect to payment_failed, keeping the decline code and text", async () => {
      const { gateway } = stubGateway({ confirmPayment: () => Promise.resolve(ok(failed)) });
      const { dependencies } = confirmDependencies({
        gateway,
        secureInput: undefined,
        methods: [ideal],
        list: { paymentMethods: [ideal] },
      });

      const result = await runConfirm(dependencies, {
        paymentMethod: { category: "bank_redirect", type: "ideal" },
      });

      expect(result).toMatchObject({
        status: "failed",
        error: {
          type: "payment_error",
          code: "payment_failed",
          declineCode: "UE_9000",
          message: "Declined.",
        },
      });
    });
  });

  describe("action required", () => {
    it("maps requires_customer_action to failed + next_action_unsupported", async () => {
      const update: PaymentUpdate = {
        status: "requires_customer_action",
        amount: 1000,
        currency: "usd",
      };
      const { gateway } = stubGateway({ confirmPayment: () => Promise.resolve(ok(update)) });
      const { dependencies } = confirmDependencies({
        gateway,
        secureInput: fakeSecureInput(ok(CARD)),
      });

      const result = await runConfirm(dependencies);

      expect(result).toMatchObject({
        status: "failed",
        error: { code: "next_action_unsupported" },
      });
    });
  });

  describe("backend failures", () => {
    it("returns failed with a non-retryable error", async () => {
      const failure: ApiFailure = {
        kind: "error",
        error: {
          type: "payment_error",
          code: "payment_failed",
          message: "msg:payment_failed",
          isRetryable: false,
        },
      };
      const { gateway, retrieveCalls } = stubGateway({
        confirmPayment: () => Promise.resolve(err(failure)),
      });
      const { dependencies } = confirmDependencies({
        gateway,
        secureInput: fakeSecureInput(ok(CARD)),
      });

      const result = await runConfirm(dependencies);

      expect(result).toEqual({ status: "failed", payment: BASE_PAYMENT, error: failure.error });
      expect(retrieveCalls).toEqual([]);
    });

    it("returns expired and sends flow.expired for a non-terminal session_expired failure", async () => {
      const failure: ApiFailure = {
        kind: "error",
        error: {
          type: "session_error",
          code: "session_expired",
          message: "msg:session_expired",
          isRetryable: false,
        },
      };
      const { gateway } = stubGateway({ confirmPayment: () => Promise.resolve(err(failure)) });
      const { dependencies, events } = confirmDependencies({
        gateway,
        secureInput: fakeSecureInput(ok(CARD)),
      });

      const result = await runConfirm(dependencies);

      expect(result).toEqual({ status: "expired", payment: BASE_PAYMENT, error: failure.error });
      expect(events).toEqual([{ type: "flow.start" }, { type: "flow.expired" }]);
    });

    it("rethrows an IntegrationError from confirmPayment and still ends the flow", async () => {
      const integrationError = new IntegrationError("invalid_credential", "boom");
      const failure: ApiFailure = { kind: "integration", error: integrationError };
      const { gateway } = stubGateway({ confirmPayment: () => Promise.resolve(err(failure)) });
      const { dependencies, events } = confirmDependencies({
        gateway,
        secureInput: fakeSecureInput(ok(CARD)),
      });

      await expect(runConfirm(dependencies)).rejects.toBe(integrationError);

      expect(events).toEqual([{ type: "flow.start" }, { type: "flow.end", ended: BASE_PAYMENT }]);
    });
  });

  describe("reconcile", () => {
    it("falls back to retrievePayment on a retryable error, and never calls confirmPayment again", async () => {
      const retryableFailure: ApiFailure = {
        kind: "error",
        error: {
          type: "network_error",
          code: "network_timeout",
          message: "msg:network_timeout",
          isRetryable: true,
        },
      };
      const update: PaymentUpdate = { status: "succeeded", amount: 1000, currency: "usd" };
      const { gateway, confirmCalls, retrieveCalls } = stubGateway({
        confirmPayment: () => Promise.resolve(err(retryableFailure)),
        retrievePayment: () => Promise.resolve(ok(update)),
      });
      const { dependencies } = confirmDependencies({
        gateway,
        secureInput: fakeSecureInput(ok(CARD)),
      });

      const result = await runConfirm(dependencies);

      expect(confirmCalls).toHaveLength(1);
      expect(retrieveCalls).toEqual([{ forceSync: true }]);
      expect(result).toMatchObject({ status: "succeeded" });
    });

    it("falls back to retrievePayment on a reconcile failure, and never calls confirmPayment again", async () => {
      const reconcileFailure: ApiFailure = { kind: "reconcile", backendCode: "IR_14" };
      const update: PaymentUpdate = { status: "processing", amount: 1000, currency: "usd" };
      const { gateway, confirmCalls, retrieveCalls } = stubGateway({
        confirmPayment: () => Promise.resolve(err(reconcileFailure)),
        retrievePayment: () => Promise.resolve(ok(update)),
      });
      const { dependencies } = confirmDependencies({
        gateway,
        secureInput: fakeSecureInput(ok(CARD)),
      });

      const result = await runConfirm(dependencies);

      expect(confirmCalls).toHaveLength(1);
      expect(retrieveCalls).toEqual([{ forceSync: true }]);
      expect(result).toMatchObject({ status: "processing" });
    });

    it("returns the retrieved status once reconcile succeeds after being open", async () => {
      const openFailure: ApiFailure = { kind: "reconcile", backendCode: "IR_14" };
      const retrieved: PaymentUpdate = { status: "succeeded", amount: 1000, currency: "usd" };
      let attempts = 0;
      const { gateway, confirmCalls, retrieveCalls } = stubGateway({
        confirmPayment: () => Promise.resolve(err(openFailure)),
        retrievePayment: () => {
          attempts += 1;
          return Promise.resolve(attempts < 2 ? err(openFailure) : ok(retrieved));
        },
      });
      const { dependencies } = confirmDependencies({
        gateway,
        secureInput: fakeSecureInput(ok(CARD)),
      });

      const result = await runConfirm(dependencies);

      expect(confirmCalls).toHaveLength(1);
      expect(retrieveCalls).toHaveLength(2);
      expect(result).toMatchObject({ status: "succeeded" });
    });

    it("returns unknown + payment_outcome_unknown once retrievePayment stays open through every retry", async () => {
      const openFailure: ApiFailure = { kind: "reconcile", backendCode: "IR_14" };
      const { gateway, confirmCalls, retrieveCalls } = stubGateway({
        confirmPayment: () => Promise.resolve(err(openFailure)),
        retrievePayment: () => Promise.resolve(err(openFailure)),
      });
      const { dependencies } = confirmDependencies({
        gateway,
        secureInput: fakeSecureInput(ok(CARD)),
      });

      const result = await runConfirm(dependencies);

      expect(confirmCalls).toHaveLength(1);
      // RECONCILE_BACKOFF.maxAttempts.
      expect(retrieveCalls).toHaveLength(5);
      expect(result).toMatchObject({
        status: "unknown",
        error: { code: "payment_outcome_unknown" },
      });
    });
  });

  describe("reconcile cancellation", () => {
    const openFailure: ApiFailure = { kind: "reconcile", backendCode: "IR_14" };
    const flush = async (): Promise<void> => {
      for (let i = 0; i < 20; i++) await Promise.resolve();
    };

    // A clock whose timers fire only when the test says so.
    function manualTimers(): { clock: ClockPort; fire: (ms: number) => void } {
      const timers: { ms: number; callback: () => void; isCleared: boolean }[] = [];
      return {
        clock: {
          now: () => 0,
          setTimeout: (callback, ms) => timers.push({ ms, callback, isCleared: false }) - 1,
          clearTimeout: (handle) => {
            const timer = typeof handle === "number" ? timers[handle] : undefined;
            if (timer !== undefined) timer.isCleared = true;
          },
        },
        fire: (ms) => {
          for (const timer of timers) if (timer.ms === ms && !timer.isCleared) timer.callback();
        },
      };
    }

    function reconciling() {
      const { gateway, retrieveCalls, retrieveSignals } = stubGateway({
        confirmPayment: () => Promise.resolve(err(openFailure)),
        retrievePayment: () => Promise.resolve(err(openFailure)),
      });
      const destroy = new AbortController();
      const timers = manualTimers();
      const { dependencies } = confirmDependencies({
        gateway,
        secureInput: fakeSecureInput(ok(CARD)),
      });
      const state = { isSettled: false };
      const result = runConfirm({
        ...dependencies,
        clock: timers.clock,
        signal: destroy.signal,
      });
      result.then(
        () => {
          state.isSettled = true;
        },
        () => {
          state.isSettled = true;
        },
      );
      return { result, state, destroy, timers, retrieveCalls, retrieveSignals };
    }

    it("stops at once when the session is destroyed between two attempts", async () => {
      const { result, state, destroy, retrieveCalls, retrieveSignals } = reconciling();
      await flush();
      expect(retrieveCalls).toHaveLength(1);
      expect(state.isSettled).toBe(false);

      destroy.abort();
      await flush();

      expect(state.isSettled).toBe(true);
      // The confirm was sent, so a destroy cannot know the outcome: never "failed" (the customer could pay twice).
      expect(await result).toMatchObject({
        status: "unknown",
        error: { code: "payment_outcome_unknown" },
      });
      expect(retrieveCalls).toHaveLength(1);
      // The retrieve was given the flow's signal, which the destroy aborted.
      expect(retrieveSignals[0]?.aborted).toBe(true);
    });

    it("stops at once when the confirm deadline passes, with an unknown outcome", async () => {
      const { result, state, timers, retrieveCalls } = reconciling();
      await flush();
      expect(retrieveCalls).toHaveLength(1);

      // CONFIRM_DEADLINE_MS
      timers.fire(100_000);
      await flush();

      expect(state.isSettled).toBe(true);
      expect(await result).toMatchObject({
        status: "unknown",
        error: { code: "payment_outcome_unknown" },
      });
      expect(retrieveCalls).toHaveLength(1);
    });

    // The confirm request itself is in flight; it ends with an open outcome once aborted.
    function confirming() {
      let endConfirm: () => void = () => undefined;
      const { gateway, retrieveCalls } = stubGateway({
        confirmPayment: () =>
          new Promise((resolve) => {
            endConfirm = () => {
              resolve(err(openFailure));
            };
          }),
        retrievePayment: () => Promise.resolve(err(openFailure)),
      });
      const destroy = new AbortController();
      const timers = manualTimers();
      const { dependencies } = confirmDependencies({
        gateway,
        secureInput: fakeSecureInput(ok(CARD)),
      });
      const result = runConfirm({ ...dependencies, clock: timers.clock, signal: destroy.signal });
      return {
        result,
        destroy,
        timers,
        retrieveCalls,
        endConfirm: () => {
          endConfirm();
        },
      };
    }

    it("returns unknown without reconciling when destroyed while the confirm is in flight", async () => {
      const { result, destroy, retrieveCalls, endConfirm } = confirming();
      await flush();

      destroy.abort();
      endConfirm();
      await flush();

      expect(await result).toMatchObject({
        status: "unknown",
        error: { code: "payment_outcome_unknown" },
      });
      expect(retrieveCalls).toHaveLength(0);
    });

    it("returns unknown without reconciling when the deadline passes while the confirm is in flight", async () => {
      const { result, timers, retrieveCalls, endConfirm } = confirming();
      await flush();

      // CONFIRM_DEADLINE_MS
      timers.fire(100_000);
      endConfirm();
      await flush();

      expect(await result).toMatchObject({
        status: "unknown",
        error: { code: "payment_outcome_unknown" },
      });
      expect(retrieveCalls).toHaveLength(0);
    });
  });

  describe("collect request", () => {
    function recordingInput(result: Result<Sensitive<CardParts>, FieldErrors | OpError>) {
      const requests: CollectRequest[] = [];
      const provider: SecureInputProvider = {
        collect: (request) => {
          requests.push(request);
          return Promise.resolve(result);
        },
      };
      return { provider, requests };
    }
    const succeeded = (): ReturnType<typeof stubGateway> =>
      stubGateway({
        confirmPayment: () =>
          Promise.resolve(ok({ status: "succeeded", amount: 1000, currency: "usd" })),
      });

    it("asks for the three card parts and the optional name, under one flow id", async () => {
      const { provider, requests } = recordingInput(ok(CARD));
      const { gateway } = succeeded();
      await runConfirm(confirmDependencies({ gateway, secureInput: provider }).dependencies);
      expect(requests).toEqual([
        {
          flowId: "flow-1",
          required: ["cardNumber", "cardExpiry", "cardCvc"],
          optional: ["cardholderName"],
        },
      ]);
    });

    it("sends the cardholder name to the gateway when the name element answered", async () => {
      const { provider } = recordingInput(
        ok(
          markSensitive<CardParts>({
            cardNumber: "4242424242424242",
            cardExpiry: { month: "12", year: "30" },
            cardCvc: "123",
            cardholderName: "Jane Doe",
          }),
        ),
      );
      const { gateway, confirmCalls } = succeeded();
      await runConfirm(confirmDependencies({ gateway, secureInput: provider }).dependencies);
      expect(confirmCalls[0]?.method).toMatchObject({
        kind: "newCard",
        card: { holderName: "Jane Doe" },
      });
    });

    it("returns the first field error with its field, ends the flow and never calls the gateway", async () => {
      const errors: FieldErrors = [
        { field: "cardExpiry", code: "expiry_in_past" },
        { field: "cardCvc", code: "cvc_incomplete" },
      ];
      const { provider } = recordingInput(err(errors));
      const { dependencies, events } = confirmDependencies({
        gateway: uncalledGateway(),
        secureInput: provider,
      });

      const result = await runConfirm(dependencies);

      expect(result).toEqual({
        status: "requires_payment_method",
        payment: BASE_PAYMENT,
        error: {
          type: "validation_error",
          code: "expiry_in_past",
          message: "msg:expiry_in_past",
          isRetryable: false,
          field: "cardExpiry",
        },
      });
      expect(events).toEqual([{ type: "flow.start" }, { type: "flow.end", ended: BASE_PAYMENT }]);
    });

    it("keeps the card-name text for the cardholder name even when form messages are set", async () => {
      const { provider } = recordingInput(
        err([{ field: "cardholderName", code: "field_required" }]),
      );
      const { dependencies } = confirmDependencies({
        gateway: uncalledGateway(),
        secureInput: provider,
      });
      const result = await runConfirm({ ...dependencies, formMessages: (code) => `form:${code}` });
      expect(result.error).toMatchObject({
        code: "field_required",
        message: "msg:field_required",
        field: "cardholderName",
      });
    });

    it("returns an internal_error value when the provider omitted a required part", async () => {
      const { provider } = recordingInput(ok(markSensitive<CardParts>({ cardCvc: "123" })));
      const result = await runConfirm(
        confirmDependencies({ gateway: uncalledGateway(), secureInput: provider }).dependencies,
      );
      expect(result.error?.code).toBe("internal_error");
    });

    it("rethrows what the provider throws and still ends the flow", async () => {
      const missing = new IntegrationError("required_field_missing", "mount the rest");
      const provider: SecureInputProvider = { collect: () => Promise.reject(missing) };
      const { dependencies, events } = confirmDependencies({
        gateway: uncalledGateway(),
        secureInput: provider,
      });
      await expect(runConfirm(dependencies)).rejects.toBe(missing);
      expect(events).toEqual([{ type: "flow.start" }, { type: "flow.end", ended: BASE_PAYMENT }]);
    });
  });

  describe("refresh in progress", () => {
    it("throws flow_in_progress and sends no flow event", async () => {
      const { dependencies, events } = confirmDependencies({
        gateway: uncalledGateway(),
        secureInput: fakeSecureInput(ok(CARD)),
        isRefreshing: true,
      });
      await expect(runConfirm(dependencies)).rejects.toMatchObject({ code: "flow_in_progress" });
      expect(events).toEqual([]);
    });
  });

  describe("saved card", () => {
    const savedCard = (over: Partial<SavedPaymentMethod> = {}): SavedPaymentMethod => ({
      id: "tok_1",
      type: "card",
      card: {
        brand: "visa",
        last4: "4242",
        expiryMonth: 12,
        expiryYear: 2030,
        isExpired: false,
      },
      isDefault: false,
      requiresCvc: true,
      ...over,
    });
    const cvcField = toSecureFieldRef("cvc-ref");
    const select = { savedPaymentMethodId: "tok_1", cvc: cvcField };
    const cvcParts = markSensitive<CardParts>({ cardCvc: "456" });
    const succeeded = (): ReturnType<typeof stubGateway> =>
      stubGateway({
        confirmPayment: () =>
          Promise.resolve(ok({ status: "succeeded", amount: 1000, currency: "usd" })),
      });

    it("throws unknown_payment_method for an id the snapshot lacks, before flow.start", async () => {
      const { dependencies, events } = confirmDependencies({
        gateway: uncalledGateway(),
        secureInput: fakeSecureInput(ok(cvcParts)),
        saved: [savedCard()],
      });
      await expect(
        runConfirm(dependencies, {
          paymentMethod: { savedPaymentMethodId: "gone", cvc: cvcField },
        }),
      ).rejects.toMatchObject({ name: "IntegrationError", code: "unknown_payment_method" });
      expect(events).toEqual([]);
    });

    it("returns requires_payment_method + payment_method_unavailable for an expired card", async () => {
      const { dependencies, events } = confirmDependencies({
        gateway: uncalledGateway(),
        secureInput: fakeSecureInput(ok(cvcParts)),
        saved: [
          savedCard({
            card: { last4: "4242", expiryMonth: 1, expiryYear: 2020, isExpired: true },
          }),
        ],
      });
      const result = await runConfirm(dependencies, { paymentMethod: select });
      expect(result).toMatchObject({
        status: "requires_payment_method",
        payment: BASE_PAYMENT,
        error: { code: "payment_method_unavailable" },
      });
      expect(events).toEqual([]);
    });

    it("throws required_field_missing when the card needs a CVC and no element was passed", async () => {
      const { dependencies } = confirmDependencies({
        gateway: uncalledGateway(),
        secureInput: fakeSecureInput(ok(cvcParts)),
        saved: [savedCard()],
      });
      await expect(
        runConfirm(dependencies, { paymentMethod: { savedPaymentMethodId: "tok_1" } }),
      ).rejects.toMatchObject({ name: "IntegrationError", code: "required_field_missing" });
    });

    it("collects only the bound CVC and confirms with the token, the wire type and the CVC", async () => {
      const requests: CollectRequest[] = [];
      const secureInput: SecureInputProvider = {
        collect: (request) => {
          requests.push(request);
          return Promise.resolve(ok(cvcParts));
        },
      };
      const { gateway, confirmCalls } = succeeded();
      const { dependencies } = confirmDependencies({
        gateway,
        secureInput,
        saved: [savedCard()],
        list: { savedFunding: new Map([["tok_1", "debit"]]) },
      });

      const result = await runConfirm(dependencies, { paymentMethod: select });

      expect(requests).toEqual([
        { flowId: "flow-1", required: ["cardCvc"], optional: [], bindings: { cardCvc: cvcField } },
      ]);
      expect(confirmCalls[0]?.method).toEqual({
        kind: "savedCard",
        paymentToken: "tok_1",
        paymentMethodType: "debit",
        cvc: markSensitive("456"),
      });
      expect(result).toMatchObject({ status: "succeeded" });
    });

    it.each([["cvc_required" as const], ["cvc_incomplete" as const], ["cvc_invalid" as const]])(
      "returns %s on the cardCvc field without calling the gateway",
      async (code) => {
        const { dependencies, events } = confirmDependencies({
          gateway: uncalledGateway(),
          secureInput: fakeSecureInput(err([{ field: "cardCvc", code }])),
          saved: [savedCard()],
        });
        const result = await runConfirm(dependencies, { paymentMethod: select });
        expect(result).toMatchObject({
          status: "requires_payment_method",
          error: { type: "validation_error", code, field: "cardCvc" },
        });
        expect(events).toEqual([{ type: "flow.start" }, { type: "flow.end", ended: BASE_PAYMENT }]);
      },
    );

    it("ignores a passed CVC when the card needs none: no collect, no card_token", async () => {
      const secureInput: SecureInputProvider = {
        collect: () => Promise.reject(new Error("collect must not be called")),
      };
      const { gateway, confirmCalls } = succeeded();
      const { dependencies } = confirmDependencies({
        gateway,
        secureInput,
        saved: [savedCard({ requiresCvc: false })],
      });

      await runConfirm(dependencies, { paymentMethod: select });

      expect(confirmCalls[0]?.method).toEqual({
        kind: "savedCard",
        paymentToken: "tok_1",
        paymentMethodType: undefined,
        cvc: undefined,
      });
    });

    it("needs no mounted element at all for a card that needs no CVC", async () => {
      const { gateway } = succeeded();
      const { dependencies } = confirmDependencies({
        gateway,
        secureInput: undefined,
        saved: [savedCard({ requiresCvc: false })],
      });
      await expect(
        runConfirm(dependencies, { paymentMethod: { savedPaymentMethodId: "tok_1" } }),
      ).resolves.toMatchObject({ status: "succeeded" });
    });

    it("passes the list's intent and the card's save support to the gateway", async () => {
      const { gateway, confirmCalls } = succeeded();
      const { dependencies } = confirmDependencies({
        gateway,
        secureInput: fakeSecureInput(ok(cvcParts)),
        saved: [savedCard()],
        list: {
          intent: { hasMandate: true, hasMandatePayment: true, isGuest: true },
          paymentMethods: [
            { type: "card", category: "card", kind: "card", saveSupport: "yes", experience: [] },
          ],
        },
      });
      await runConfirm(dependencies, { paymentMethod: select });
      expect(confirmCalls[0]).toMatchObject({
        intent: { hasMandate: true, hasMandatePayment: true, isGuest: true },
        saveConsent: { isChecked: false, saveSupport: "yes" },
      });
    });
  });
  describe("registry method", () => {
    const ideal = { category: "bank_redirect", type: "ideal" };
    const listed = [
      {
        type: "ideal",
        category: "bank_redirect",
        kind: "redirect",
        saveSupport: "no",
        experience: ["redirect"],
      },
      { type: "card", category: "card", kind: "card", saveSupport: "yes", experience: [] },
    ] as const;
    const noReturnUrl: PaymentSummary = {
      id: "pay_123",
      status: "requires_confirmation",
      amount: 1000,
      kind: "payment",
    };
    const succeeded = (): ReturnType<typeof stubGateway> =>
      stubGateway({
        confirmPayment: () =>
          Promise.resolve(ok({ status: "succeeded", amount: 1000, currency: "usd" })),
      });

    it("confirms a listed method without any secure input and sends its row", async () => {
      const { gateway, confirmCalls } = succeeded();
      const { dependencies, logNames } = confirmDependencies({
        gateway,
        secureInput: undefined,
        methods: listed,
        list: { paymentMethods: listed },
      });
      await expect(runConfirm(dependencies, { paymentMethod: ideal })).resolves.toMatchObject({
        status: "succeeded",
      });
      expect(confirmCalls[0]?.method).toMatchObject({ kind: "method", row: { type: "ideal" } });
      expect(logNames).toContain("payment.confirm.started");
    });

    it("logs the selected public type, not the card", async () => {
      const { gateway } = succeeded();
      const calls: { name: string; fields: unknown }[] = [];
      const { dependencies } = confirmDependencies({
        gateway,
        secureInput: undefined,
        methods: listed,
      });
      await runConfirm(
        {
          ...dependencies,
          logger: {
            ...dependencies.logger,
            log: (name, fields) => {
              calls.push({ name, fields });
            },
          },
        },
        { paymentMethod: ideal },
      );
      expect(calls.find((call) => call.name === "payment.confirm.started")?.fields).toEqual({
        "openpurchase.payment_method.type": "ideal",
        trigger: "headless",
      });
    });

    it("reads the card as the same method whether it is explicit or implied", async () => {
      const { gateway, confirmCalls } = succeeded();
      const { dependencies } = confirmDependencies({
        gateway,
        secureInput: fakeSecureInput(ok(CARD)),
      });
      await runConfirm(dependencies, { paymentMethod: { category: "card", type: "card" } });
      expect(confirmCalls[0]?.method.kind).toBe("newCard");
    });

    it("throws return_url_required before the flow starts when no return url exists", async () => {
      const { dependencies, events } = confirmDependencies({
        gateway: uncalledGateway(),
        secureInput: undefined,
        methods: listed,
        payment: noReturnUrl,
      });
      await expect(runConfirm(dependencies, { paymentMethod: ideal })).rejects.toMatchObject({
        name: "IntegrationError",
        code: "return_url_required",
      });
      expect(events).toEqual([]);
    });

    it("takes the return url of the call when the payment has none", async () => {
      const { gateway, confirmCalls } = succeeded();
      const { dependencies } = confirmDependencies({
        gateway,
        secureInput: undefined,
        methods: listed,
        payment: noReturnUrl,
      });
      await runConfirm(dependencies, {
        paymentMethod: ideal,
        returnUrl: "https://merchant.test/back",
      });
      expect(confirmCalls[0]?.returnUrl).toBe("https://merchant.test/back");
    });

    it("keeps a card without a return url as it was", async () => {
      const { gateway } = succeeded();
      const { dependencies } = confirmDependencies({
        gateway,
        secureInput: fakeSecureInput(ok(CARD)),
        payment: noReturnUrl,
      });
      await expect(runConfirm(dependencies)).resolves.toMatchObject({ status: "succeeded" });
    });

    it("throws unknown_payment_method for a pair the registry does not hold", async () => {
      for (const paymentMethod of [
        { category: "bank_redirect", type: "blik" },
        { category: "wallet", type: "ideal" },
        { category: "card", type: "ideal" },
        // The card is `card/card` only: the reader folds credit and debit into it, a choice does not.
        { category: "card", type: "credit" },
        { category: "card", type: "debit" },
      ]) {
        const { dependencies, events } = confirmDependencies({
          gateway: uncalledGateway(),
          secureInput: undefined,
          methods: listed,
        });
        await expect(runConfirm(dependencies, { paymentMethod })).rejects.toMatchObject({
          code: "unknown_payment_method",
        });
        expect(events).toEqual([]);
      }
    });

    it("answers payment_method_unavailable, with no request, for a method the list no longer holds", async () => {
      const { dependencies, events, logNames } = confirmDependencies({
        gateway: uncalledGateway(),
        secureInput: undefined,
        methods: [listed[1]],
      });
      const result = await runConfirm(dependencies, { paymentMethod: ideal });
      expect(result).toMatchObject({
        status: "requires_payment_method",
        error: { code: "payment_method_unavailable" },
      });
      expect(events).toEqual([]);
      expect(logNames).toContain("payment.confirm.selection_stale");
    });

    it("logs an expired saved card as a stale selection too", async () => {
      const expired: SavedPaymentMethod = {
        id: "tok_1",
        type: "card",
        card: { last4: "4242", expiryMonth: 1, expiryYear: 2020, isExpired: true },
        isDefault: false,
        requiresCvc: false,
      };
      const { dependencies, logNames } = confirmDependencies({
        gateway: uncalledGateway(),
        secureInput: undefined,
        saved: [expired],
      });
      const result = await runConfirm(dependencies, {
        paymentMethod: { savedPaymentMethodId: "tok_1" },
      });
      expect(result.error?.code).toBe("payment_method_unavailable");
      expect(logNames).toContain("payment.confirm.selection_stale");
    });

    it("refuses a new method with a blank required field before any request", async () => {
      const compiled: { paymentMethod: string; category: string }[] = [];
      const config = readSdkConfig(fixture, () => undefined);
      if (config === undefined) throw new Error("the recorded config must parse");
      const { dependencies, events } = confirmDependencies({
        gateway: uncalledGateway(),
        secureInput: undefined,
        methods: listed,
        list: { paymentMethods: listed },
      });
      const getList = (): PaymentMethodList | undefined => dependencies.getList();
      const forms = createFormsEngine({
        fieldConfig: createE2FieldConfig({
          slot: { whenSettled: () => Promise.resolve({ status: "ready", config }) },
          createFieldConfig: () => ({
            id: "fake",
            fieldsFor: (request) => {
              compiled.push({ paymentMethod: request.paymentMethod, category: request.category });
              return {
                specs: [
                  {
                    id: "bank_redirect.ideal.bank_name",
                    target: {
                      path: ["payment_method_data", "bank_redirect", "ideal", "bank_name"],
                    },
                    kind: "bank",
                    order: 1,
                    shouldRenderWhenPrefilled: false,
                    rules: [{ rule: "required" }],
                    maxLength: 255,
                    label: { text: "Bank" },
                  },
                ],
                diagnostics: {
                  rejectedTargets: 0,
                  droppedRegexes: 0,
                  optionsConflicts: 0,
                  providerCounts: {},
                },
                events: [],
                isCached: false,
              };
            },
          }),
        }),
        getList,
        clock: fakeClock(),
        logger: dependencies.logger,
      });
      const result = await runConfirm({ ...dependencies, forms }, { paymentMethod: ideal });
      expect(compiled).toEqual([{ paymentMethod: "ideal", category: "bank_redirect" }]);
      expect(result).toMatchObject({
        status: "requires_payment_method",
        error: { code: "field_required", field: "bank_redirect.ideal.bank_name" },
      });
      expect(events.map((event) => event.type)).toEqual(["flow.start", "flow.end"]);
    });

    it("passes the tick of the selected method with that method's save support", async () => {
      const { gateway, confirmCalls } = succeeded();
      const { dependencies } = confirmDependencies({
        gateway,
        secureInput: undefined,
        methods: listed,
        list: { paymentMethods: listed },
      });
      await runConfirm(dependencies, { paymentMethod: ideal, saveConsent: { isChecked: true } });
      expect(confirmCalls[0]?.saveConsent).toEqual({ isChecked: true, saveSupport: "no" });
    });
  });
});

const SUCCESS: PaymentUpdate = { status: "succeeded", amount: 1000, currency: "usd" };
const OPEN_FAILURE: ApiFailure = { kind: "reconcile", backendCode: "IR_14" };
const DECLINE: ApiFailure = {
  kind: "error",
  error: { type: "payment_error", code: "payment_failed", message: "x", isRetryable: false },
};

const succeeding = (): ReturnType<typeof stubGateway> =>
  stubGateway({ confirmPayment: () => Promise.resolve(ok(SUCCESS)) });

// Records every log with its attributes, which the plain fake logger does not keep.
function recorded(dependencies: ConfirmDependencies) {
  const logs: { name: string; fields: unknown; level: unknown }[] = [];
  const logger: Logger = {
    ...dependencies.logger,
    log: (name, fields, level) => {
      logs.push({ name, fields, level });
    },
  };
  return { dependencies: { ...dependencies, logger }, logs };
}

const fieldsOf = (logs: ReturnType<typeof recorded>["logs"], name: string): unknown =>
  logs.find((log) => log.name === name)?.fields;

const walletConfirm = (over: Partial<WalletConfirm> = {}): WalletConfirm => ({
  row: GOOGLE_PAY_ROW,
  connector: "stripe",
  payment: markSensitive({ wallet: "paypal", data: { orderId: "ORDER_1" } }),
  beforeSend: () => Promise.resolve(undefined),
  onActionRequired: () => undefined,
  collected: markSensitive({ email: "a@b.co" }),
  ...over,
});

// A forms engine that records what it was asked and answers a form of the given specs.
function recordingForms(
  specs: Parameters<typeof planForm>[0]["specs"] = [],
  prefilled: Record<string, string> = {},
) {
  const calls: {
    request: Parameters<FormsEngine["compile"]>[0];
    options: Parameters<FormsEngine["compile"]>[1];
  }[] = [];
  const forms: FormsEngine = {
    compile: (request, options) => {
      calls.push({ request, options });
      return Promise.resolve(
        planForm({
          specs,
          paymentMethodType: request.paymentMethod,
          requiresCardFields: request.kind === "card",
          prefill: prefillOf(prefilled),
          intentHasEmail: false,
          diagnostics: ZERO_DIAGNOSTICS,
        }),
      );
    },
    dispose: () => undefined,
  };
  return { forms, calls };
}

const savedVisa: SavedPaymentMethod = {
  id: "tok_1",
  type: "card",
  card: { last4: "4242", expiryMonth: 12, expiryYear: 2030, isExpired: false },
  isDefault: false,
  requiresCvc: false,
};

describe("the order of a confirm's steps", () => {
  it("has started the flow before the caller gets its promise", async () => {
    const { gateway } = succeeding();
    const { dependencies, events } = confirmDependencies({
      gateway,
      secureInput: fakeSecureInput(ok(CARD)),
    });
    const running = runConfirm(dependencies);
    expect(events).toEqual([{ type: "flow.start" }]);
    await running;
  });

  it("compiles the form, reads the card, checks the url, asks the wallet hook and only then sends", async () => {
    const steps: string[] = [];
    const { gateway } = stubGateway({
      confirmPayment: () => {
        steps.push("request");
        return Promise.resolve(ok(SUCCESS));
      },
    });
    const { dependencies } = confirmDependencies({
      gateway,
      secureInput: {
        collect: () => {
          steps.push("card");
          return Promise.resolve(ok(CARD));
        },
      },
      list: {},
    });
    const { forms } = recordingForms();
    await runConfirm({
      ...dependencies,
      forms: {
        compile: async (...args) => {
          steps.push("form");
          return forms.compile(...args);
        },
        dispose: () => undefined,
      },
    });
    expect(steps).toEqual(["form", "card", "request"]);
  });

  it("reads no card when the form is refused", async () => {
    let reads = 0;
    const { dependencies } = confirmDependencies({
      gateway: uncalledGateway(),
      secureInput: {
        collect: () => {
          reads += 1;
          return Promise.resolve(ok(CARD));
        },
      },
      list: {},
    });
    const { forms } = recordingForms([spec("billing.address.zip")]);
    const result = await runConfirm({ ...dependencies, forms });
    expect(result).toMatchObject({ error: { code: "field_required" } });
    expect(reads).toBe(0);
  });

  it("refuses a url only after the card was read, and before the wallet hook or any request", async () => {
    const steps: string[] = [];
    const { dependencies, events } = confirmDependencies({
      gateway: uncalledGateway(),
      secureInput: {
        collect: () => {
          steps.push("card");
          return Promise.resolve(ok(CARD));
        },
      },
      lastCategory: "bank_redirect",
    });
    const { dependencies: logged, logs } = recorded(dependencies);
    await expect(
      runConfirm(logged, { returnUrl: "http://merchant.test/back" }),
    ).rejects.toMatchObject({ name: "IntegrationError", code: "return_url_invalid" });
    expect(steps).toEqual(["card"]);
    expect(fieldsOf(logs, "security.url_rejected")).toEqual({
      context: "return_url",
      reason: "scheme",
    });
    expect(events.map((event) => event.type)).toEqual(["flow.start", "flow.end"]);
    expect(logged.lastConfirm.category).toBe("bank_redirect");
  });

  it("gives the request the flow's signal, which a destroy aborts", async () => {
    const { gateway } = stubGateway({});
    const { dependencies } = confirmDependencies({
      gateway,
      secureInput: fakeSecureInput(ok(CARD)),
    });
    const destroy = new AbortController();
    let seen: AbortSignal | undefined;
    await runConfirm({
      ...dependencies,
      signal: destroy.signal,
      gateway: {
        ...gateway,
        confirmPayment: (input, options) => {
          seen = options?.signal;
          destroy.abort();
          return gateway.confirmPayment(input).catch(() => err(DECLINE));
        },
      },
    });
    expect(seen?.aborted).toBe(true);
  });
});

describe("a wallet's confirm", () => {
  const ready = (over: Partial<Parameters<typeof confirmDependencies>[0]> = {}) => {
    const stub = succeeding();
    const harness = confirmDependencies({
      gateway: stub.gateway,
      secureInput: undefined,
      lastCategory: "card",
      ...over,
    });
    return { ...harness, ...stub, ...recorded(harness.dependencies) };
  };

  it("pays through its own sheet, logs the wallet as the trigger and reads no card", async () => {
    const { dependencies, confirmCalls, logs } = ready({ isSheetOpen: true });
    await expect(runConfirm(dependencies, {}, walletConfirm())).resolves.toMatchObject({
      status: "succeeded",
    });
    expect(confirmCalls[0]).toMatchObject({
      method: { kind: "wallet", connector: "stripe" },
      collected: markSensitive({ email: "a@b.co" }),
    });
    expect(fieldsOf(logs, "payment.confirm.started")).toEqual({
      "openpurchase.payment_method.type": "google_pay",
      trigger: "wallet",
    });
    expect(dependencies.lastConfirm.category).toBe("wallet");
  });

  it("ignores a method choice of the merchant: the wallet is what is paid with", async () => {
    const { dependencies, confirmCalls } = ready();
    await runConfirm(
      dependencies,
      { paymentMethod: { savedPaymentMethodId: "gone" } },
      walletConfirm(),
    );
    expect(confirmCalls[0]?.method.kind).toBe("wallet");
  });

  it("sends nothing and keeps the earlier category when the hook ends the flow", async () => {
    const stopped = {
      status: "requires_payment_method",
      payment: BASE_PAYMENT,
      error: DECLINE.error,
    } as const;
    const { dependencies, confirmCalls, events } = ready();
    const wallet = walletConfirm({ beforeSend: () => Promise.resolve(stopped) });
    await expect(runConfirm(dependencies, {}, wallet)).resolves.toBe(stopped);
    expect(confirmCalls).toEqual([]);
    expect(dependencies.lastConfirm.category).toBe("card");
    expect(events.map((event) => event.type)).toEqual(["flow.start", "flow.end"]);
  });

  it("tells the sheet that the payment needs the customer", async () => {
    const needsAction: PaymentUpdate = {
      ...SUCCESS,
      status: "requires_customer_action",
      nextAction: { kind: "unsupported", type: "qr_code_information" },
    };
    const { gateway } = stubGateway({
      confirmPayment: () => Promise.resolve(ok(needsAction)),
    });
    const { dependencies } = ready({ gateway });
    let told = 0;
    await runConfirm(dependencies, {}, walletConfirm({ onActionRequired: () => (told += 1) }));
    expect(told).toBe(1);
  });
});

describe("what the request and the form are built from", () => {
  it("says the intent already has an email when the list says so", async () => {
    const { gateway, confirmCalls } = succeeding();
    const { dependencies } = confirmDependencies({
      gateway,
      secureInput: fakeSecureInput(ok(CARD)),
      list: { hasEmail: true },
    });
    await runConfirm(dependencies);
    expect(confirmCalls[0]?.intent).toMatchObject({ hasEmail: true });
  });

  it("takes the save support of the chosen method, not of the first listed", async () => {
    const listed = [
      { type: "card", category: "card", kind: "card", saveSupport: "yes", experience: [] },
      {
        type: "ideal",
        category: "bank_redirect",
        kind: "redirect",
        saveSupport: "some-connectors",
        experience: ["redirect"],
      },
    ] as const;
    const { gateway, confirmCalls } = succeeding();
    const { dependencies } = confirmDependencies({
      gateway,
      secureInput: undefined,
      methods: listed,
      list: { paymentMethods: listed },
    });
    await runConfirm(dependencies, {
      paymentMethod: { category: "bank_redirect", type: "ideal" },
    });
    expect(confirmCalls[0]?.saveConsent).toEqual({
      isChecked: false,
      saveSupport: "some-connectors",
    });
  });

  it("refuses a method listed only under another category", async () => {
    const { dependencies } = confirmDependencies({
      gateway: uncalledGateway(),
      secureInput: undefined,
      methods: [
        {
          type: "ideal",
          category: "bank_transfer",
          kind: "redirect",
          saveSupport: "no",
          experience: ["redirect"],
        },
      ],
    });
    const result = await runConfirm(dependencies, {
      paymentMethod: { category: "bank_redirect", type: "ideal" },
    });
    expect(result).toMatchObject({
      error: { code: "payment_method_unavailable", isRetryable: true },
    });
  });

  it("does not offer a retry for an expired saved card, and logs that it was a saved one", async () => {
    const card = { last4: "4242", expiryMonth: 1, expiryYear: 2020, isExpired: true };
    const harness = confirmDependencies({
      gateway: uncalledGateway(),
      secureInput: undefined,
      saved: [{ ...savedVisa, card }],
    });
    const { dependencies, logs } = recorded(harness.dependencies);
    const result = await runConfirm(dependencies, {
      paymentMethod: { savedPaymentMethodId: "tok_1" },
    });
    expect(result).toMatchObject({ error: { isRetryable: false } });
    expect(fieldsOf(logs, "payment.confirm.selection_stale")).toEqual({
      "openpurchase.payment_method.type": "card",
      saved: true,
    });
  });

  it("logs a gone method as not saved, by its type", async () => {
    const harness = confirmDependencies({ gateway: uncalledGateway(), secureInput: undefined });
    const { dependencies, logs } = recorded(harness.dependencies);
    await runConfirm(dependencies, {
      paymentMethod: { category: "bank_redirect", type: "ideal" },
    });
    expect(fieldsOf(logs, "payment.confirm.selection_stale")).toEqual({
      "openpurchase.payment_method.type": "ideal",
      saved: false,
    });
  });

  it("needs the card element for a saved card whose security code is asked for", async () => {
    const { dependencies, events } = confirmDependencies({
      gateway: uncalledGateway(),
      secureInput: undefined,
      saved: [{ ...savedVisa, requiresCvc: true }],
    });
    await expect(
      runConfirm(dependencies, {
        paymentMethod: { savedPaymentMethodId: "tok_1", cvc: toSecureFieldRef("cvc-ref") },
      }),
    ).rejects.toMatchObject({ code: "unknown_payment_method" });
    expect(events).toEqual([]);
  });

  it.each([
    { kind: "payment", mandateType: "non_mandate" },
    { kind: "setup", mandateType: "mandate" },
  ] as const)("compiles a new card's form for a $kind", async ({ kind, mandateType }) => {
    const { gateway } = succeeding();
    const { dependencies } = confirmDependencies({
      gateway,
      secureInput: fakeSecureInput(ok(CARD)),
      list: { payment: { ...BASE_PAYMENT, kind } },
    });
    const { forms, calls } = recordingForms();
    const values = markSensitive({ email: "a@b.co" });
    await runConfirm({ ...dependencies, forms }, { forms: { values } });
    expect(calls).toEqual([
      {
        request: { paymentMethod: "card", category: "card", kind: "card", mandateType, values },
        options: { cardType: undefined },
      },
    ]);
  });

  it("compiles a saved card's form for its funding, and counts what is missing without refusing", async () => {
    const { gateway, confirmCalls } = succeeding();
    const harness = confirmDependencies({
      gateway,
      secureInput: undefined,
      saved: [savedVisa],
      list: { savedFunding: new Map([["tok_1", "debit"]]) },
    });
    const { dependencies, logs } = recorded(harness.dependencies);
    const { forms, calls } = recordingForms([
      spec("billing.address.zip"),
      spec("billing.address.city"),
    ]);
    await runConfirm(
      { ...dependencies, forms },
      { paymentMethod: { savedPaymentMethodId: "tok_1" } },
    );
    expect(calls[0]?.options).toEqual({ cardType: "debit" });
    expect(fieldsOf(logs, "forms.required_unmet")).toEqual({
      count: 2,
      enforced: false,
      saved: true,
    });
    expect(confirmCalls).toHaveLength(1);
    expect(confirmCalls[0]).not.toHaveProperty("form");
  });

  it("writes no default for a field the customer emptied", async () => {
    const { gateway, confirmCalls } = succeeding();
    const { dependencies } = confirmDependencies({
      gateway,
      secureInput: undefined,
      saved: [savedVisa],
      list: {},
    });
    const { forms } = recordingForms(
      [
        spec("billing.address.line1", { shouldRenderWhenPrefilled: true }),
        spec("billing.address.city", { shouldRenderWhenPrefilled: true }),
      ],
      { "billing.address.line1": "1 Main St", "billing.address.city": "Berlin" },
    );
    await runConfirm(
      { ...dependencies, forms },
      {
        paymentMethod: { savedPaymentMethodId: "tok_1" },
        forms: {
          values: markSensitive({ "billing.address.line1": "" }),
          cleared: ["billing.address.line1"],
        },
      },
    );
    expect((confirmCalls[0]?.form ?? []).map(({ path }) => path.join("."))).toEqual([
      "payment_method_data.billing.address.city",
    ]);
  });
});

describe("how an open outcome is asked about", () => {
  const open = (retrievePayment: PaymentsGateway["retrievePayment"]) => {
    const stub = stubGateway({
      confirmPayment: () => Promise.resolve(err(OPEN_FAILURE)),
      retrievePayment,
    });
    const harness = confirmDependencies({
      gateway: stub.gateway,
      secureInput: fakeSecureInput(ok(CARD)),
    });
    return { ...harness, ...stub };
  };

  it("stays unknown, never failed, when the question itself is answered with a failure", async () => {
    const { dependencies, retrieveCalls } = open(() => Promise.resolve(err(DECLINE)));
    await expect(runConfirm(dependencies)).resolves.toMatchObject({
      status: "unknown",
      error: { code: "payment_outcome_unknown", isRetryable: false },
    });
    expect(retrieveCalls).toHaveLength(1);
  });

  describe("when the payment still waits for a confirm", () => {
    const timedOut: ApiFailure = {
      kind: "error",
      error: { type: "network_error", code: "network_timeout", message: "x", isRetryable: true },
    };
    const waiting = (status: PaymentUpdate["status"]): PaymentUpdate => ({ ...SUCCESS, status });
    const lost = (failure: ApiFailure, answers: readonly PaymentUpdate[]) => {
      const queue = [...answers];
      const stub = stubGateway({
        confirmPayment: () => Promise.resolve(err(failure)),
        retrievePayment: () => {
          const answer = queue.length > 1 ? queue.shift() : queue[0];
          return Promise.resolve(answer === undefined ? err(OPEN_FAILURE) : ok(answer));
        },
      });
      const harness = confirmDependencies({
        gateway: stub.gateway,
        secureInput: fakeSecureInput(ok(CARD)),
      });
      return { ...harness, ...stub };
    };

    it.each(["requires_payment_method", "requires_confirmation"] as const)(
      "reports the lost call as retryable, never a decline (%s)",
      async (status) => {
        const { dependencies, confirmCalls, retrieveCalls } = lost(timedOut, [waiting(status)]);
        await expect(runConfirm(dependencies)).resolves.toMatchObject({
          status: "requires_payment_method",
          payment: { status },
          error: { code: "network_timeout", isRetryable: true },
        });
        expect(confirmCalls).toHaveLength(1);
        expect(retrieveCalls).toHaveLength(5);
      },
    );

    it("reports a retryable internal_error when the backend itself left the outcome open", async () => {
      const { dependencies } = lost(OPEN_FAILURE, [waiting("requires_payment_method")]);
      await expect(runConfirm(dependencies)).resolves.toMatchObject({
        status: "requires_payment_method",
        error: { code: "internal_error", isRetryable: true },
      });
    });

    it("keeps asking, so a request that arrives late still settles the payment", async () => {
      const { dependencies, retrieveCalls } = lost(timedOut, [
        waiting("requires_payment_method"),
        SUCCESS,
      ]);
      await expect(runConfirm(dependencies)).resolves.toMatchObject({ status: "succeeded" });
      expect(retrieveCalls).toHaveLength(2);
    });

    it("still reports a decline the backend recorded", async () => {
      const { dependencies, retrieveCalls } = lost(timedOut, [waiting("failed")]);
      await expect(runConfirm(dependencies)).resolves.toMatchObject({
        status: "failed",
        error: { code: "card_declined" },
      });
      expect(retrieveCalls).toHaveLength(1);
    });
  });

  it("does not ask again after an error that is not an open outcome, and rethrows it", async () => {
    const broken = new TypeError("broken");
    const { dependencies, retrieveCalls, events } = open(() => Promise.reject(broken));
    await expect(runConfirm(dependencies)).rejects.toBe(broken);
    expect(retrieveCalls).toHaveLength(1);
    expect(events.map((event) => event.type)).toEqual(["flow.start", "flow.end"]);
  });

  it("waits longer before each attempt", async () => {
    const { dependencies } = open(() => Promise.resolve(err(OPEN_FAILURE)));
    const waits: number[] = [];
    const clock = fakeClock();
    await runConfirm({
      ...dependencies,
      clock: {
        ...clock,
        setTimeout: (callback, ms) => {
          waits.push(ms);
          return clock.setTimeout(callback, ms);
        },
      },
    });
    // The flow's own deadline, then the four waits between five attempts.
    expect(waits).toEqual([100_000, 1000, 2000, 4000, 8000]);
  });

  it.each([
    { title: "a failure", answer: () => err(DECLINE), status: "unknown" },
    {
      title: "an integration failure",
      answer: () =>
        err({
          kind: "integration",
          error: new IntegrationError("invalid_credential", "boom"),
        } as const),
      status: "unknown",
    },
    { title: "the payment", answer: () => ok(SUCCESS), status: "succeeded" },
  ])(
    "reports $status when the session is destroyed while the question is answered with $title",
    async ({ answer, status }) => {
      const destroy = new AbortController();
      const { dependencies } = open(() => {
        destroy.abort();
        return Promise.resolve(answer());
      });
      await expect(runConfirm({ ...dependencies, signal: destroy.signal })).resolves.toMatchObject({
        status,
      });
    },
  );
});
