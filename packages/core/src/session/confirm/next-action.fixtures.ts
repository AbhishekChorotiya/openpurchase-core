// Test harness for the next-action flows: runConfirm with a manual clock, scripted fake host, gateway and presenter.
import { type ApiFailure, toOpError } from "../../api/failures/map-api-failure.js";
import type {
  MethodIndicator,
  PollStatus,
  ThreeDsAuthentication,
} from "../../api/readers/three-ds.js";
import type { PaymentsGateway } from "../../api/gateway/payments.js";
import { readNextAction } from "../../api/readers/next-action.js";
import type { PaymentUpdate } from "../../api/readers/payment.js";
import type { PaymentSummary } from "../../domain/payment.js";
import { err, ok, type Result } from "../../lib/result.js";
import { markSensitive } from "../../lib/brand.js";
import type {
  AuthorizeOutcome,
  DdcOutcome,
  NavigationReason,
  NextActionHost,
  ThreeDsMethodOutcome,
} from "../../ports/next-action-host.js";
import type { ClockPort } from "../../ports/clock.js";
import type { DevicePort } from "../../ports/device.js";
import type {
  NextActionPresenter,
  NextActionView,
  PresenterOutcome,
} from "../../ports/next-action-presenter.js";
import type { Logger } from "../../telemetry/logger.js";
import { type ConfirmDependencies, type ConfirmOptions, runConfirm } from "./confirm.js";
import { runHandleNextAction } from "./handle-next-action.js";
import type { CardParts } from "../../ports/secure-input.js";
import { fakeStartGate } from "../state/start-gate.fixtures.js";
import type { SessionFlowEvent, SessionMachineState } from "../state/session-machine.js";
import type { SessionSnapshot } from "../state/snapshot.js";

export const RETURN_URL = "https://merchant.test/return";
export const BANK_URL = "https://bank.test/3ds?token=top-secret-token";
export const DDC_URL = "https://ddc.test/frame";
export const API_ORIGIN = "https://api.test";

export const PAYMENT: PaymentSummary = {
  id: "pay_123",
  status: "requires_confirmation",
  amount: 1000,
  kind: "payment",
  returnUrl: RETURN_URL,
};

const CARD = markSensitive<CardParts>({
  cardNumber: "4242424242424242", // gitleaks:allow
  cardExpiry: { month: "12", year: "30" },
  cardCvc: "123",
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 50; i++) await Promise.resolve();
};

// A clock that only moves when the test says so; `advance` fires due timers in order.
function manualClock() {
  let now = 0;
  let lastId = 0;
  const timers = new Map<number, { at: number; callback: () => void }>();
  const clock: ClockPort = {
    now: () => now,
    setTimeout: (callback, ms) => {
      lastId += 1;
      timers.set(lastId, { at: now + ms, callback });
      return lastId;
    },
    clearTimeout: (handle) => {
      if (typeof handle === "number") timers.delete(handle);
    },
  };
  return {
    clock,
    async advance(ms: number): Promise<void> {
      const target = now + ms;
      for (;;) {
        await settle();
        const due = [...timers.entries()]
          .filter(([, timer]) => timer.at <= target)
          .sort(([, a], [, b]) => a.at - b.at)[0];
        if (due === undefined) break;
        timers.delete(due[0]);
        now = Math.max(now, due[1].at);
        due[1].callback();
      }
      now = target;
      await settle();
    },
  };
}

export const update = (
  status: PaymentUpdate["status"],
  nextAction?: { readonly type: string; readonly [field: string]: unknown },
  extra: Partial<PaymentUpdate> = {},
): PaymentUpdate => ({
  status,
  amount: 1000,
  currency: "USD",
  ...(nextAction && { nextAction: readNextAction(nextAction) }),
  ...extra,
});

export const redirect = (url = BANK_URL, extra: Partial<PaymentUpdate> = {}): PaymentUpdate =>
  update("requires_customer_action", { type: "redirect_to_url", redirect_to_url: url }, extra);

export const ddc = (iframeUrl = DDC_URL, timeoutMs?: number): PaymentUpdate =>
  update("requires_customer_action", {
    type: "invoke_ddc",
    ddc_data: { iframe_url: iframeUrl, ...(timeoutMs !== undefined && { timeout_ms: timeoutMs }) },
  });

const AUTHENTICATION_URL = `${API_ORIGIN}/payments/pay_123/3ds/authentication`;
export const AUTHORIZE_URL = `${API_ORIGIN}/payments/pay_123/3ds/authorize`;
export const METHOD_URL = "https://acs.test/method";

export const threeDs = (
  data: Record<string, unknown> = {},
  nextAction: Record<string, unknown> = {},
): PaymentUpdate =>
  update("requires_customer_action", {
    type: "three_ds_invoke",
    three_ds_data: {
      three_ds_authentication_url: AUTHENTICATION_URL,
      three_ds_authorize_url: AUTHORIZE_URL,
      three_ds_method_details: {
        three_ds_method_data_submission: true,
        three_ds_method_data: "method-blob",
        three_ds_method_url: METHOD_URL,
        consume_post_message_for_three_ds_method_completion: false,
      },
      ...data,
    },
    ...nextAction,
  });

export const hiddenIframe = (data: Record<string, unknown> = {}): PaymentUpdate =>
  update("requires_customer_action", {
    type: "invoke_hidden_iframe",
    iframe_data: {
      three_ds_method_url: METHOD_URL,
      three_ds_method_data_submission: true,
      three_ds_method_data: "method-blob",
      method_key: "threeDSMethodData",
      ...data,
    },
  });

export const authentication = (
  transStatus: ThreeDsAuthentication["transStatus"],
  hasChallenge = false,
): Result<ThreeDsAuthentication, ApiFailure> =>
  ok({
    transStatus,
    ...(hasChallenge && {
      challenge: { acsUrl: "https://acs.test/challenge", request: "creq-blob", fieldName: "creq" },
    }),
  });

export const open = (): Result<never, ApiFailure> =>
  err({
    kind: "error",
    error: toOpError("network_timeout", (code) => code, { isRetryable: true }),
  });

export const rejected = (): Result<never, ApiFailure> =>
  err({ kind: "error", error: toOpError("payment_failed", (code) => code) });

type Scripted<T> = T | "never" | "throw";

// A presenter answer after `afterMs` of the manual clock: how long the customer takes.
interface DelayedPresenterOutcome {
  readonly afterMs: number;
  readonly outcome: PresenterOutcome;
}

export interface Scenario {
  // The update the confirm answers with; a `handleNextAction` scenario has no confirm and starts from `retrieve`.
  readonly confirm?: PaymentUpdate;
  // Runs the engine's handleNextAction instead of its confirm.
  readonly isNextActionRun?: boolean;
  // What the session machine is in when the flow starts; default `ready`.
  readonly phase?: SessionMachineState;
  readonly retrieve?: readonly Result<PaymentUpdate, ApiFailure>[];
  readonly ddc?: readonly Scripted<DdcOutcome>[];
  readonly method?: readonly Scripted<ThreeDsMethodOutcome>[];
  readonly authorize?: readonly Scripted<AuthorizeOutcome>[];
  readonly authenticate?: readonly Result<ThreeDsAuthentication, ApiFailure>[];
  readonly complete?: readonly Result<PaymentUpdate, ApiFailure>[];
  readonly polls?: readonly Result<PollStatus, ApiFailure>[];
  // Omitted: the platform has no presenter.
  readonly present?: readonly Scripted<PresenterOutcome | DelayedPresenterOutcome>[];
  readonly isNavigationAccepted?: boolean;
  readonly payment?: PaymentSummary;
  readonly options?: ConfirmOptions;
  readonly canUseLocalHttp?: boolean;
  readonly sdkOrigin?: string;
  readonly apiOrigin?: string | null;
}

export interface Harness {
  readonly result: ReturnType<typeof runConfirm>;
  readonly clock: ReturnType<typeof manualClock>;
  readonly events: SessionFlowEvent[];
  readonly logs: { name: string; attributes: object }[];
  readonly flushes: { isUnloading?: boolean | undefined }[];
  readonly navigations: { url: string; reason: NavigationReason }[];
  readonly ddcCalls: { url: string; timeoutMs: number; signal: AbortSignal }[];
  readonly methodCalls: {
    url: string;
    fieldName: string;
    value: string;
    completion: string;
    timeoutMs: number;
    signal: AbortSignal;
  }[];
  readonly authorizeCalls: {
    url: string;
    messageOrigins: readonly string[];
    timeoutMs: number;
    signal: AbortSignal;
  }[];
  readonly presented: { view: NextActionView; signal: AbortSignal }[];
  readonly retrieves: { forceSync: boolean }[];
  readonly authenticateCalls: MethodIndicator[];
  readonly completeCalls: MethodIndicator[];
  readonly pollCalls: string[];
  readonly confirms: unknown[];
  readonly abort: () => void;
  readonly state: { isSettled: boolean };
}

export function start(scenario: Scenario): Harness {
  const clock = manualClock();
  const events: SessionFlowEvent[] = [];
  const logs: Harness["logs"] = [];
  const flushes: Harness["flushes"] = [];
  const navigations: Harness["navigations"] = [];
  const ddcCalls: Harness["ddcCalls"] = [];
  const methodCalls: Harness["methodCalls"] = [];
  const authorizeCalls: Harness["authorizeCalls"] = [];
  const presented: Harness["presented"] = [];
  const retrieves: Harness["retrieves"] = [];
  const authenticateCalls: MethodIndicator[] = [];
  const completeCalls: MethodIndicator[] = [];
  const pollCalls: string[] = [];
  const confirms: unknown[] = [];
  const retrieveQueue = [...(scenario.retrieve ?? [])];
  const ddcQueue = [...(scenario.ddc ?? [])];
  const methodQueue = [...(scenario.method ?? [])];
  const authorizeQueue = [...(scenario.authorize ?? [])];
  const authenticateQueue = [...(scenario.authenticate ?? [])];
  const completeQueue = [...(scenario.complete ?? [])];
  const pollQueue = [...(scenario.polls ?? [])];
  const presentQueue = [...(scenario.present ?? [])];
  const lifetime = new AbortController();
  const payment = scenario.payment ?? PAYMENT;

  // After the script runs out, the last answer repeats.
  const next = <T>(queue: T[]): T | undefined => {
    const value = queue.shift() ?? queue.at(-1);
    if (value !== undefined && queue.length === 0) queue.push(value);
    return value;
  };

  const gateway: PaymentsGateway = {
    loadPaymentMethodList: () => Promise.reject(new Error("not used")),
    confirmPayment: (input) => {
      confirms.push(input);
      return scenario.confirm === undefined
        ? Promise.reject(new Error("no confirm in this scenario"))
        : Promise.resolve(ok(scenario.confirm));
    },
    retrievePayment: (options) => {
      retrieves.push(options);
      return Promise.resolve(next(retrieveQueue) ?? open());
    },
    authenticate3ds: ({ methodIndicator }) => {
      authenticateCalls.push(methodIndicator);
      return Promise.resolve(next(authenticateQueue) ?? open());
    },
    completeAuthorize: ({ methodIndicator }) => {
      completeCalls.push(methodIndicator);
      return Promise.resolve(next(completeQueue) ?? open());
    },
    pollStatus: ({ pollId }) => {
      pollCalls.push(pollId);
      return Promise.resolve(next(pollQueue) ?? ok("pending"));
    },
    loadSdkConfig: () => Promise.reject(new Error("not used")),
    loadSessionTokens: () => Promise.reject(new Error("not used")),
    postSessionTokens: () => Promise.reject(new Error("not used")),
  };
  const scripted = <T>(queue: Scripted<T>[], fallback: T): Promise<T> => {
    const value = next(queue) ?? fallback;
    if (value === "never") return new Promise(() => undefined);
    if (value === "throw") return Promise.reject(new Error("boom"));
    return Promise.resolve(value);
  };
  const host: NextActionHost = {
    navigate: (url, reason) => {
      navigations.push({ url, reason });
      return Promise.resolve({ accepted: scenario.isNavigationAccepted ?? true });
    },
    runDdc: (url, options) => {
      ddcCalls.push({ url, ...options });
      return scripted(ddcQueue, { kind: "message", redirectMode: "if_required", url: "" });
    },
    runThreeDsMethod: (request, options) => {
      methodCalls.push({ ...request, ...options });
      return scripted(methodQueue, { kind: "completed" });
    },
    runAuthorize: (request, options) => {
      authorizeCalls.push({ ...request, ...options });
      return scripted(authorizeQueue, { kind: "timeout" });
    },
  };
  const presenter: NextActionPresenter | undefined =
    scenario.present === undefined
      ? undefined
      : {
          present: (view, options) => {
            presented.push({ view, ...options });
            const answer = next(presentQueue) ?? { type: "dismissed", reason: "close" };
            if (answer === "never") return new Promise(() => undefined);
            if (answer === "throw") return Promise.reject(new Error("boom"));
            if ("afterMs" in answer) {
              return new Promise((resolve) => {
                clock.clock.setTimeout(() => {
                  resolve(answer.outcome);
                }, answer.afterMs);
              });
            }
            return Promise.resolve(answer);
          },
        };
  const logger: Logger = {
    log: (name, attributes) => {
      logs.push({ name, attributes });
    },
    flush: (options) => {
      flushes.push(options ?? {});
    },
    destroy: () => undefined,
  };
  const snapshot: SessionSnapshot = {
    id: payment.id,
    state: "ready",
    payment,
    paymentMethods: [],
    savedPaymentMethods: [],
  };
  const device: DevicePort = {
    browserName: () => "fake",
    browserInfo: () => ({
      userAgent: "ua",
      language: "en",
      colorDepth: 24,
      screenHeight: 1,
      screenWidth: 1,
      timeZone: 0,
    }),
  };
  const dependencies: ConfirmDependencies = {
    snapshot: { getState: () => snapshot, subscribe: () => () => undefined },
    send: (event) => {
      events.push(event);
    },
    gateway,
    getList: () => undefined,
    gate: fakeStartGate(() => scenario.phase ?? "ready", events),
    lastConfirm: { category: undefined },
    nextId: () => "flow-1",
    secureInput: { collect: () => Promise.resolve(ok(CARD)) },
    device,
    clock: clock.clock,
    messages: (code) => `msg:${code}`,
    logger,
    host,
    presenter,
    apiOrigin: scenario.apiOrigin === null ? undefined : (scenario.apiOrigin ?? API_ORIGIN),
    signal: lifetime.signal,
    canUseLocalHttp: scenario.canUseLocalHttp,
    sdkOrigin: scenario.sdkOrigin,
    forms: {
      compile: () => Promise.reject(new Error("no list, so no form is compiled")),
      dispose: () => undefined,
    },
  };
  const state = { isSettled: false };
  const result =
    scenario.isNextActionRun === true
      ? runHandleNextAction(dependencies)
      : runConfirm(dependencies, scenario.options);
  result.then(
    () => {
      state.isSettled = true;
    },
    () => {
      state.isSettled = true;
    },
  );
  return {
    result,
    clock,
    events,
    logs,
    flushes,
    navigations,
    ddcCalls,
    methodCalls,
    authorizeCalls,
    presented,
    retrieves,
    authenticateCalls,
    completeCalls,
    pollCalls,
    confirms,
    abort: () => {
      lifetime.abort();
    },
    state,
  };
}

export const flowEnds = (events: SessionFlowEvent[]): number =>
  events.filter((event) => event.type === "flow.end").length;
export const logged = (harness: Harness, name: string) =>
  harness.logs.filter((log) => log.name === name).map((log) => log.attributes);
