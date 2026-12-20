// Shared fixtures of the wallet tests: the recorded E3 response, a payment update and a clock that only moves when told.
import { type ApiFailure, toOpError } from "../../../api/map-api-failure.js";
import type { PaymentsGateway } from "../../../api/gateway/payments.js";
import sample from "../../../api/readers/session-tokens/session-tokens.fixtures.json" with { type: "json" };
import { SensitiveIntentPrefill } from "../../../api/readers/intent-prefill.js";
import type { PaymentMethodList } from "../../../api/readers/payment-method-list.js";
import type { PaymentUpdate } from "../../../api/readers/payment.js";
import { type ApplePaySessionTokenEntry } from "../../../api/readers/session-tokens/apple-pay.js";
import { type GooglePaySessionTokenEntry } from "../../../api/readers/session-tokens/google-pay.js";
import { type PaypalSessionTokenEntry } from "../../../api/readers/session-tokens/paypal.js";
import { type PostSessionTokens } from "../../../api/readers/session-tokens/post-session-tokens.js";
import {
  readSessionTokens,
  type SessionTokens,
} from "../../../api/readers/session-tokens/read-session-tokens.js";
import type { PaymentSummary } from "../../../domain/payment.js";
import { err, ok, type Result } from "../../../lib/result.js";
import type { ClockPort } from "../../../ports/clock.js";
import type { DevicePort } from "../../../ports/device.js";
import type { NextActionHost } from "../../../ports/next-action-host.js";
import type { Logger } from "../../../telemetry/logger.js";
import type { ConfirmDeps } from "../../confirm/confirm.js";
import { readSdkConfig } from "../../../api/readers/sdk-config.js";
import { ZERO_DIAGNOSTICS } from "../../../forms/forms.fixtures.js";
import type { FieldSpec } from "../../../forms/types.js";
import { SDK_CONFIG_BODY } from "../../../api/readers/sdk-config.fixtures.js";
import { createFormsEngine, type FormsEngine } from "../../form-bridge/forms-engine.js";
import { createE2FieldConfig } from "../../form-bridge/field-config-source.js";
import type { SessionFlowEvent, SessionMachineState } from "../../state/session-machine.js";
import { fakeStartGate } from "../../state/start-gate.fixtures.js";
import { createWalletSheets } from "./wallet-sheets.js";
import type { SessionSnapshot } from "../../state/snapshot.js";

export const googleEntryBody = sample.session_token.find(
  ({ wallet_name: name }) => name === "google_pay",
);

export function tokensOf(...entries: readonly unknown[]): SessionTokens {
  const tokens = readSessionTokens(
    { payment_id: "pay_1", session_token: entries },
    () => undefined,
  );
  if (tokens === undefined) throw new Error("the fake tokens must parse");
  return tokens;
}

export const appleEntryBody = sample.session_token.find(
  ({ wallet_name: name }) => name === "apple_pay",
);

export function appleEntry(over: object = {}): ApplePaySessionTokenEntry {
  const [entry] = tokensOf({ ...appleEntryBody, ...over }).entries;
  if (entry?.wallet !== "apple_pay") throw new Error("the fake entry must be Apple Pay");
  return entry;
}

export const paypalEntryBody = sample.session_token.find(
  ({ wallet_name: name }) => name === "paypal",
);

export function paypalEntry(over: object = {}): PaypalSessionTokenEntry {
  const [entry] = tokensOf({ ...paypalEntryBody, ...over }).entries;
  if (entry?.wallet !== "paypal") throw new Error("the fake entry must be PayPal");
  return entry;
}

// E9's answer for a PayPal order: the order id and the action that tells the page to confirm.
export const ORDER_REPLY: PostSessionTokens = {
  status: "requires_confirmation",
  orderId: "ORDER_1",
};

export const postedOrder = (
  over: Partial<PostSessionTokens> = {},
): Result<PostSessionTokens, never> => ok({ ...ORDER_REPLY, ...over });

export function googleEntry(over: object = {}): GooglePaySessionTokenEntry {
  const [entry] = tokensOf({ ...googleEntryBody, ...over }).entries;
  if (entry?.wallet !== "google_pay") throw new Error("the fake entry must be Google Pay");
  return entry;
}

// The recorded sheet is 65.40 USD, so the intent amount is 6540.
export const INTENT_AMOUNT = 6540;

export function paymentUpdate(over: Partial<PaymentUpdate> = {}): PaymentUpdate {
  return {
    status: "requires_confirmation",
    amount: INTENT_AMOUNT,
    currency: "USD",
    netAmount: INTENT_AMOUNT,
    ...over,
  };
}

export interface FakeClock extends ClockPort {
  // Runs every timer due within `ms`, in order.
  advance(ms: number): void;
  // Moves `now()` alone, as a stepped wall clock does (a sync, a manual change): no timer runs and none moves.
  step(ms: number): void;
}

export function fakeClock(start = 0): FakeClock {
  // Timers run on elapsed time; `now()` is that plus whatever the wall clock was stepped by.
  let elapsed = 0;
  let stepped = 0;
  let nextHandle = 1;
  const timers = new Map<number, { at: number; callback: () => void }>();
  return {
    now: () => start + elapsed + stepped,
    setTimeout(callback, ms) {
      const handle = nextHandle++;
      timers.set(handle, { at: elapsed + ms, callback });
      return handle;
    },
    clearTimeout(handle) {
      if (typeof handle === "number") timers.delete(handle);
    },
    step(ms) {
      stepped += ms;
    },
    advance(ms) {
      const target = elapsed + ms;
      for (;;) {
        const due = [...timers]
          .filter(([, timer]) => timer.at <= target)
          .sort(([, a], [, b]) => a.at - b.at)[0];
        if (due === undefined) break;
        timers.delete(due[0]);
        elapsed = due[1].at;
        due[1].callback();
      }
      elapsed = target;
    },
  };
}

// Lets promise continuations run: no timer, no real wait.
export async function flush(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
}

const messages = (code: string): string => `msg:${code}`;

const PAYMENT: PaymentSummary = {
  id: "pay_1",
  status: "requires_payment_method",
  amount: INTENT_AMOUNT,
  currency: "USD",
  kind: "payment",
  returnUrl: "https://merchant.test/return",
};

export const transportFailure = (): Result<never, ApiFailure> =>
  err({ kind: "error", error: toOpError("network_timeout", messages, { isRetryable: true }) });

export interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

export function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

export interface FixtureOptions {
  readonly confirmPayment?: PaymentsGateway["confirmPayment"];
  readonly retrievePayment?: PaymentsGateway["retrievePayment"];
  readonly loadSessionTokens?: PaymentsGateway["loadSessionTokens"];
  readonly postSessionTokens?: PaymentsGateway["postSessionTokens"];
  readonly state?: SessionSnapshot["state"];
  // The session machine's state the start gate sees: `refreshing` is no public state.
  readonly isRefreshing?: boolean;
  // Wraps the real form engine, e.g. to hold or change a compile.
  readonly forms?: (real: FormsEngine) => FormsEngine;
  // The fields the field config asks for (none by default: no E2).
  readonly fieldSpecs?: readonly FieldSpec[];
}

// The deps a wallet flow shares with confirm, over a fake gateway that records its calls.
export function createConfirmFixture(over: FixtureOptions = {}) {
  const clock = fakeClock();
  const logs: { name: string; attributes: unknown }[] = [];
  const logger: Logger = {
    log: (name, attributes) => {
      logs.push({ name, attributes });
    },
    flush: () => undefined,
    destroy: () => undefined,
  };
  let nextId = 0;
  const events: SessionFlowEvent[] = [];
  const confirmCalls: Parameters<PaymentsGateway["confirmPayment"]>[0][] = [];
  const retrieveCalls: Parameters<PaymentsGateway["retrievePayment"]>[0][] = [];
  const postCalls: Parameters<PaymentsGateway["postSessionTokens"]>[0][] = [];
  const list: PaymentMethodList = {
    payment: PAYMENT,
    paymentMethods: [
      {
        type: "google_pay",
        category: "wallet",
        kind: "wallet",
        saveSupport: "no",
        experience: ["sdk"],
      },
      {
        type: "apple_pay",
        category: "wallet",
        kind: "wallet",
        saveSupport: "no",
        experience: ["sdk"],
      },
      {
        type: "paypal",
        category: "wallet",
        kind: "redirect",
        saveSupport: "no",
        experience: ["sdk", "redirect"],
      },
    ],
    savedPaymentMethods: [],
    savedFunding: new Map(),
    cardNetworksByType: {},
    prefill: new SensitiveIntentPrefill(),
    hasEmail: false,
    intent: { hasMandate: false, hasMandatePayment: false, isGuest: false },
  };
  const unused = (name: string) => () => {
    throw new Error(`${name} must not be called`);
  };
  const gateway: PaymentsGateway = {
    loadPaymentMethodList: unused("loadPaymentMethodList"),
    confirmPayment: (input, options) => {
      confirmCalls.push(input);
      return (
        over.confirmPayment?.(input, options) ??
        Promise.resolve(ok(paymentUpdate({ status: "succeeded" })))
      );
    },
    retrievePayment: (input, options) => {
      retrieveCalls.push(input);
      return over.retrievePayment?.(input, options) ?? Promise.resolve(ok(paymentUpdate()));
    },
    authenticate3ds: unused("authenticate3ds"),
    completeAuthorize: unused("completeAuthorize"),
    pollStatus: unused("pollStatus"),
    loadSdkConfig: unused("loadSdkConfig"),
    loadSessionTokens: (input, options) =>
      over.loadSessionTokens?.(input, options) ?? Promise.resolve(ok(tokensOf(googleEntryBody))),
    postSessionTokens: (input, options) => {
      postCalls.push(input);
      return over.postSessionTokens?.(input, options) ?? unused("postSessionTokens")();
    },
  };
  const sdkConfig = readSdkConfig(SDK_CONFIG_BODY, () => undefined);
  const realForms = createFormsEngine({
    fieldConfig: createE2FieldConfig({
      slot: {
        whenSettled: () =>
          Promise.resolve(
            over.fieldSpecs !== undefined && sdkConfig !== undefined
              ? { status: "ready", config: sdkConfig }
              : { status: "unavailable", reason: "test" },
          ),
      },
      createFieldConfig: () => ({
        id: "fake",
        fieldsFor: () => ({
          specs: over.fieldSpecs ?? [],
          diagnostics: ZERO_DIAGNOSTICS,
          events: [],
          isCached: false,
        }),
      }),
    }),
    getList: () => list,
    clock,
    logger,
  });
  const snapshot: SessionSnapshot = {
    id: PAYMENT.id,
    state: over.state ?? "ready",
    payment: PAYMENT,
    paymentMethods: list.paymentMethods,
    savedPaymentMethods: [],
  };
  const unusedHost: NextActionHost = {
    navigate: () => Promise.reject(new Error("navigate must not be called")),
    runDdc: () => Promise.reject(new Error("runDdc must not be called")),
    runThreeDsMethod: () => Promise.reject(new Error("runThreeDsMethod must not be called")),
    runAuthorize: () => Promise.reject(new Error("runAuthorize must not be called")),
  };
  const device: DevicePort = {
    browserName: () => "fake-browser",
    browserInfo: () => ({
      userAgent: "fake-agent",
      language: "en",
      colorDepth: 24,
      screenHeight: 900,
      screenWidth: 1440,
      timeZone: 0,
    }),
  };
  // The session machine as the gate sees it: a state the test sets, and the events the flow sends.
  let phase: SessionMachineState =
    over.isRefreshing === true ? "refreshing" : (over.state ?? "ready");
  const sheets = createWalletSheets({
    clock,
    onError: (error) => {
      throw error;
    },
  });
  const gate = fakeStartGate(() => phase, events, sheets);
  const confirm: ConfirmDeps = {
    snapshot: { getState: () => snapshot, subscribe: () => () => undefined },
    send: (event) => {
      events.push(event);
    },
    gateway,
    getList: () => list,
    gate,
    lastConfirm: { category: undefined },
    nextId: () => `id-${(nextId += 1)}`,
    secureInput: undefined,
    device,
    clock,
    messages,
    logger,
    host: unusedHost,
    signal: new AbortController().signal,
    forms: over.forms?.(realForms) ?? realForms,
  };
  return {
    clock,
    logs,
    events,
    confirmCalls,
    retrieveCalls,
    postCalls,
    list,
    confirm,
    sheets,
    setPhase: (next: SessionMachineState) => {
      phase = next;
    },
  };
}
