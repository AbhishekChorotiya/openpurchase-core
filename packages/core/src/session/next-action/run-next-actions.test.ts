// Tests for the next-action flows through runConfirm: navigation, DDC, polling, caps, deadline and abort.
import { describe, expect, it } from "vitest";

import {
  type ApiFailure,
  type PaymentsGateway,
  type PaymentUpdate,
  toOpError,
} from "../../api/index.js";
import type { PaymentSummary } from "../../domain/index.js";
import { err, markSensitive, ok, type Result } from "../../lib/index.js";
import type {
  ClockPort,
  DdcOutcome,
  DevicePort,
  NavigationReason,
  NextActionHost,
} from "../../ports/index.js";
import type { Logger } from "../../telemetry/index.js";
import { type ConfirmDeps, type ConfirmOptions, runConfirm } from "../confirm.js";
import type { SecureParts } from "../providers/secure-input.js";
import type { SessionFlowEvent } from "../session-machine.js";
import type { SessionSnapshot } from "../snapshot.js";

const RETURN_URL = "https://merchant.test/return";
const BANK_URL = "https://bank.test/3ds?token=top-secret-token";
const DDC_URL = "https://ddc.test/frame";

const PAYMENT: PaymentSummary = {
  id: "pay_123",
  status: "requires_confirmation",
  amount: 1000,
  kind: "payment",
  returnUrl: RETURN_URL,
};

const CARD = markSensitive<SecureParts>({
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
      timers.delete(handle as number);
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

const update = (
  status: PaymentUpdate["status"],
  nextAction?: PaymentUpdate["nextAction"],
): PaymentUpdate => ({
  status,
  amount: 1000,
  currency: "USD",
  ...(nextAction && { nextAction }),
});

const redirect = (url = BANK_URL): PaymentUpdate =>
  update("requires_customer_action", { type: "redirect_to_url", redirect_to_url: url });

const ddc = (iframeUrl = DDC_URL, timeoutMs?: number): PaymentUpdate =>
  update("requires_customer_action", {
    type: "invoke_ddc",
    ddc_data: { iframe_url: iframeUrl, ...(timeoutMs !== undefined && { timeout_ms: timeoutMs }) },
  });

const open = (): Result<PaymentUpdate, ApiFailure> =>
  err({
    kind: "error",
    error: toOpError("network_timeout", (code) => code, { isRetryable: true }),
  });

interface Harness {
  readonly result: Promise<Awaited<ReturnType<typeof runConfirm>>>;
  readonly clock: ReturnType<typeof manualClock>;
  readonly events: SessionFlowEvent[];
  readonly logs: { name: string; attributes: object }[];
  readonly flushes: { isUnloading?: boolean | undefined }[];
  readonly navigations: { url: string; reason: NavigationReason }[];
  readonly ddcCalls: { url: string; timeoutMs: number; signal: AbortSignal }[];
  readonly retrieves: { forceSync: boolean }[];
  readonly confirms: unknown[];
  readonly abort: () => void;
  readonly state: { isSettled: boolean };
}

function start(scenario: {
  readonly confirm: PaymentUpdate;
  readonly retrieve?: readonly Result<PaymentUpdate, ApiFailure>[];
  readonly ddc?: readonly (DdcOutcome | "never" | "throw")[];
  readonly isNavigationAccepted?: boolean;
  readonly payment?: PaymentSummary;
  readonly options?: ConfirmOptions;
  readonly allowLocalHttp?: boolean;
  readonly sdkOrigin?: string;
}): Harness {
  const clock = manualClock();
  const events: SessionFlowEvent[] = [];
  const logs: Harness["logs"] = [];
  const flushes: Harness["flushes"] = [];
  const navigations: Harness["navigations"] = [];
  const ddcCalls: Harness["ddcCalls"] = [];
  const retrieves: Harness["retrieves"] = [];
  const confirms: unknown[] = [];
  const retrieveQueue = [...(scenario.retrieve ?? [])];
  const ddcQueue = [...(scenario.ddc ?? [])];
  const lifetime = new AbortController();
  const payment = scenario.payment ?? PAYMENT;

  const gateway: PaymentsGateway = {
    loadPaymentMethodList: () => Promise.reject(new Error("not used")),
    confirmCard: (input) => {
      confirms.push(input);
      return Promise.resolve(ok(scenario.confirm));
    },
    retrievePayment: (options) => {
      retrieves.push(options);
      const next = retrieveQueue.shift() ?? retrieveQueue.at(-1);
      // After the script runs out, the last answer repeats.
      if (next !== undefined && retrieveQueue.length === 0) retrieveQueue.push(next);
      return Promise.resolve(next ?? open());
    },
  };
  const host: NextActionHost = {
    navigate: (url, reason) => {
      navigations.push({ url, reason });
      return Promise.resolve({ accepted: scenario.isNavigationAccepted ?? true });
    },
    runDdc: (url, options) => {
      ddcCalls.push({ url, ...options });
      const next = ddcQueue.shift() ?? { kind: "message", redirectMode: "if_required", url: "" };
      if (next === "never") return new Promise(() => undefined);
      if (next === "throw") return Promise.reject(new Error("boom"));
      return Promise.resolve(next);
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
  const deps: ConfirmDeps = {
    snapshot: { getState: () => snapshot, subscribe: () => () => undefined },
    send: (event) => {
      events.push(event);
    },
    gateway,
    getList: () => undefined,
    isRefreshing: () => false,
    nextId: () => "flow-1",
    secureInput: { collect: () => Promise.resolve(ok(CARD)) },
    device,
    clock: clock.clock,
    messages: (code) => `msg:${code}`,
    logger,
    host,
    signal: lifetime.signal,
    allowLocalHttp: scenario.allowLocalHttp,
    sdkOrigin: scenario.sdkOrigin,
  };
  const state = { isSettled: false };
  const result = runConfirm(deps, scenario.options);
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
    retrieves,
    confirms,
    abort: () => {
      lifetime.abort();
    },
    state,
  };
}

const flowEnds = (events: SessionFlowEvent[]): number =>
  events.filter((event) => event.type === "flow.end").length;
const logged = (harness: Harness, name: string) =>
  harness.logs.filter((log) => log.name === name).map((log) => log.attributes);

describe("redirect_to_url", () => {
  it("navigates, flushes for unload, and never settles until the 30 s fallback", async () => {
    const h = start({ confirm: redirect() });
    await h.clock.advance(29_999);

    expect(h.navigations).toEqual([{ url: BANK_URL, reason: "redirect_to_url" }]);
    expect(h.flushes).toEqual([{ isUnloading: true }]);
    expect(h.state.isSettled).toBe(false);
    expect(flowEnds(h.events)).toBe(0);

    await h.clock.advance(1);
    const result = await h.result;
    expect(result).toMatchObject({ status: "unknown", error: { code: "payment_outcome_unknown" } });
    expect(flowEnds(h.events)).toBe(1);
  });

  it("logs the presented navigation without the URL", async () => {
    const h = start({ confirm: redirect() });
    await h.clock.advance(30_000);
    await h.result;

    expect(logged(h, "next_action.received")).toEqual([
      { "openpurchase.next_action.type": "redirect_to_url" },
    ]);
    expect(logged(h, "next_action.presented")).toEqual([
      { "openpurchase.next_action.type": "redirect_to_url", presenter: "navigation" },
    ]);
    expect(logged(h, "navigation.redirect")).toEqual([{ reason: "redirect_to_url" }]);
    expect(logged(h, "next_action.completed")).toEqual([
      {
        "openpurchase.next_action.type": "redirect_to_url",
        outcome: "navigation_stalled",
        duration_ms: 30_000,
      },
    ]);
    expect(logged(h, "payment.confirm.completed")).toEqual([]);
  });

  it("fails with next_action_unsupported when the host refuses", async () => {
    const h = start({ confirm: redirect(), isNavigationAccepted: false });
    expect(await h.result).toMatchObject({
      status: "failed",
      error: { code: "next_action_unsupported" },
    });
    expect(flowEnds(h.events)).toBe(1);
  });

  it.each([
    ["http", "http://bank.test/3ds", "scheme"],
    ["javascript", "javascript:alert(1)", "scheme"],
    ["credentials", "https://u:p@bank.test/3ds", "credentials"],
    ["too long", `https://bank.test/${"a".repeat(8192)}`, "length"],
    ["not a URL", "nonsense", "parse"],
  ])("rejects a %s URL without navigating", async (label, url, reason) => {
    const h = start({ confirm: redirect(url) });
    expect(await h.result).toMatchObject({
      status: "failed",
      error: { code: "next_action_unsupported" },
    });
    expect(h.navigations).toEqual([]);
    expect(logged(h, "security.url_rejected")).toEqual([{ context: "redirect_to_url", reason }]);
  });

  it("rejects the SDK origin", async () => {
    const h = start({ confirm: redirect("https://sdk.test/x"), sdkOrigin: "https://sdk.test" });
    await h.result;
    expect(h.navigations).toEqual([]);
    expect(logged(h, "security.url_rejected")).toEqual([
      { context: "redirect_to_url", reason: "sdk_origin" },
    ]);
  });

  it("lets http://localhost through only with allowLocalHttp", async () => {
    const blocked = start({ confirm: redirect("http://localhost:5252/mock") });
    await blocked.result;
    expect(blocked.navigations).toEqual([]);

    const allowed = start({
      confirm: redirect("http://localhost:5252/mock"),
      allowLocalHttp: true,
    });
    await allowed.clock.advance(30_000);
    await allowed.result;
    expect(allowed.navigations).toEqual([
      { url: "http://localhost:5252/mock", reason: "redirect_to_url" },
    ]);
  });
});

describe("unsupported and malformed next actions", () => {
  it("fails immediately for an unsupported type", async () => {
    const h = start({
      confirm: update("requires_customer_action", { type: "display_voucher_information" }),
    });
    expect(await h.result).toMatchObject({
      status: "failed",
      error: { code: "next_action_unsupported" },
    });
    expect(logged(h, "next_action.unsupported")).toEqual([
      { "openpurchase.next_action.type": "display_voucher_information" },
    ]);
    expect(h.retrieves).toEqual([]);
    expect(flowEnds(h.events)).toBe(1);
  });

  it("fails for a missing next_action", async () => {
    const h = start({ confirm: update("requires_customer_action") });
    expect(await h.result).toMatchObject({ error: { code: "next_action_unsupported" } });
    expect(logged(h, "next_action.received")).toEqual([]);
  });

  it.each([
    ["redirect_to_url", { type: "redirect_to_url", redirect_to_url: 5 }],
    ["invoke_ddc", { type: "invoke_ddc" }],
  ])("fails with api_unexpected_response for a malformed %s", async (type, nextAction) => {
    const h = start({ confirm: update("requires_customer_action", nextAction) });
    expect(await h.result).toMatchObject({
      status: "failed",
      error: { code: "api_unexpected_response" },
    });
    expect(logged(h, "contract.schema_mismatch")).toEqual([
      { endpoint: "next_action", path: type },
    ]);
  });
});

describe("invoke_ddc", () => {
  it("runs DDC, polls, and returns the settled payment", async () => {
    const h = start({
      confirm: ddc(DDC_URL, 4000),
      ddc: [{ kind: "message", redirectMode: "if_required", url: "" }],
      retrieve: [ok(ddc(DDC_URL, 4000)), ok(update("succeeded"))],
    });
    await h.clock.advance(1000);

    expect(await h.result).toMatchObject({ status: "succeeded" });
    expect(h.ddcCalls).toHaveLength(1);
    expect(h.ddcCalls[0]).toMatchObject({ url: DDC_URL, timeoutMs: 4000 });
    expect(h.retrieves).toEqual([{ forceSync: false }, { forceSync: false }]);
    expect(logged(h, "next_action.completed")).toEqual([
      { "openpurchase.next_action.type": "invoke_ddc", outcome: "message", duration_ms: 0 },
    ]);
    expect(logged(h, "next_action.presented")).toEqual([]);
    expect(logged(h, "poll.completed")).toEqual([
      { kind: "ddc", attempts: 2, outcome: "progressed" },
    ]);
    expect(logged(h, "payment.confirm.completed")).toEqual([
      {
        "openpurchase.payment.status": "succeeded",
        duration_ms: 1000,
        "openpurchase.next_actions": ["invoke_ddc"],
      },
    ]);
    expect(flowEnds(h.events)).toBe(1);
  });

  it("clamps the host timeout", async () => {
    const h = start({ confirm: ddc(DDC_URL, 999_999), retrieve: [ok(update("succeeded"))] });
    await h.result;
    expect(h.ddcCalls[0]?.timeoutMs).toBe(15_000);
  });

  it("navigates for a required message whose URL equals the returnUrl plus allowed params", async () => {
    const target = `${RETURN_URL}?payment_id=pay_123&status=requires_customer_action`;
    const h = start({
      confirm: ddc(),
      ddc: [{ kind: "message", redirectMode: "required", url: target }],
    });
    await h.clock.advance(30_000);

    expect(h.navigations).toEqual([{ url: target, reason: "ddc_redirect" }]);
    expect(h.retrieves).toEqual([]);
    expect(await h.result).toMatchObject({ status: "unknown" });
    expect(logged(h, "navigation.redirect")).toEqual([{ reason: "ddc_redirect" }]);
  });

  it("logs one completion when the navigation after a required message is refused", async () => {
    const target = `${RETURN_URL}?payment_id=pay_123&status=requires_customer_action`;
    const h = start({
      confirm: ddc(),
      ddc: [{ kind: "message", redirectMode: "required", url: target }],
      isNavigationAccepted: false,
    });
    expect(await h.result).toMatchObject({ error: { code: "next_action_unsupported" } });
    expect(logged(h, "next_action.completed")).toHaveLength(1);
  });

  it.each([
    ["another origin", "https://evil.test/return"],
    ["an unknown param", `${RETURN_URL}?token=x`],
    ["a javascript URL", "javascript:alert(1)"],
  ])("does not navigate for a required message with %s, and polls instead", async (label, url) => {
    const h = start({
      confirm: ddc(),
      ddc: [{ kind: "message", redirectMode: "required", url }],
      retrieve: [ok(update("succeeded"))],
    });
    expect(await h.result).toMatchObject({ status: "succeeded" });
    expect(h.navigations).toEqual([]);
    expect(logged(h, "security.url_rejected")).toEqual([
      { context: "ddc", reason: "redirect_mode_url" },
    ]);
  });

  it.each([
    ["timeout", { kind: "timeout" } as const],
    ["frame_error", { kind: "frame_error" } as const],
    ["a host that throws", "throw" as const],
  ])("polls after %s", async (label, outcome) => {
    const h = start({ confirm: ddc(), ddc: [outcome], retrieve: [ok(update("succeeded"))] });
    expect(await h.result).toMatchObject({ status: "succeeded" });
    expect(h.retrieves).toHaveLength(1);
  });

  it("rejects an iframe_url on the SDK origin before running DDC", async () => {
    const h = start({ confirm: ddc("https://sdk.test/f"), sdkOrigin: "https://sdk.test" });
    expect(await h.result).toMatchObject({ error: { code: "next_action_unsupported" } });
    expect(h.ddcCalls).toEqual([]);
    expect(logged(h, "security.url_rejected")).toEqual([{ context: "ddc", reason: "sdk_origin" }]);
  });

  it("does not re-run the same DDC while the payment still asks for it", async () => {
    const h = start({
      confirm: ddc(),
      retrieve: [ok(ddc()), ok(ddc()), ok(ddc()), ok(update("succeeded"))],
    });
    await h.clock.advance(60_000);

    expect(await h.result).toMatchObject({ status: "succeeded" });
    expect(h.ddcCalls).toHaveLength(1);
    expect(h.retrieves).toHaveLength(4);
  });

  it("returns unknown when the poll is exhausted, force-syncing the last attempt", async () => {
    const h = start({ confirm: ddc(), retrieve: [ok(ddc())] });
    await h.clock.advance(60_000);

    expect(await h.result).toMatchObject({
      status: "unknown",
      error: { code: "payment_outcome_unknown" },
    });
    expect(h.ddcCalls).toHaveLength(1);
    expect(h.retrieves.map((call) => call.forceSync)).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      true,
    ]);
    expect(logged(h, "poll.completed")).toEqual([
      { kind: "ddc", attempts: 8, outcome: "exhausted" },
    ]);
  });

  it("retries an open retrieve error and reports a final one", async () => {
    const recovered = start({ confirm: ddc(), retrieve: [open(), ok(update("succeeded"))] });
    await recovered.clock.advance(1000);
    expect(await recovered.result).toMatchObject({ status: "succeeded" });

    const rejected = start({
      confirm: ddc(),
      retrieve: [err({ kind: "error", error: toOpError("payment_failed", (code) => code) })],
    });
    expect(await rejected.result).toMatchObject({
      status: "failed",
      error: { code: "payment_failed" },
    });
  });

  it("continues the hop loop when the poll finds a new next action", async () => {
    const h = start({ confirm: ddc(), retrieve: [ok(redirect())] });
    await h.clock.advance(30_000);

    expect(h.navigations).toEqual([{ url: BANK_URL, reason: "redirect_to_url" }]);
    expect(await h.result).toMatchObject({ status: "unknown" });
  });

  it("stops after five hops with next_action_loop_exceeded", async () => {
    const urls = ["a", "b", "c", "d", "e", "f"].map((name) => `https://ddc.test/${name}`);
    const h = start({
      confirm: ddc(urls[0]),
      retrieve: urls.slice(1).map((url) => ok(ddc(url))),
    });
    await h.clock.advance(60_000);

    expect(await h.result).toMatchObject({
      status: "failed",
      error: { code: "next_action_loop_exceeded" },
    });
    expect(h.ddcCalls.map((call) => call.url)).toEqual(urls.slice(0, 5));
  });
});

describe("deadline and abort", () => {
  it("returns unknown at 100 s when a DDC frame never answers", async () => {
    const h = start({ confirm: ddc(), ddc: ["never"] });
    await h.clock.advance(99_999);
    expect(h.state.isSettled).toBe(false);

    await h.clock.advance(1);
    expect(await h.result).toMatchObject({
      status: "unknown",
      error: { code: "payment_outcome_unknown" },
    });
    expect(h.ddcCalls[0]?.signal.aborted).toBe(true);
    expect(flowEnds(h.events)).toBe(1);
  });

  it("returns unknown at 100 s when the poll is still waiting", async () => {
    const h = start({ confirm: ddc(), retrieve: [open()] });
    await h.clock.advance(100_000);
    expect(await h.result).toMatchObject({ status: "unknown" });
  });

  it("cancels with authentication_cancelled when the engine is destroyed during DDC", async () => {
    const h = start({ confirm: ddc(), ddc: ["never"] });
    await h.clock.advance(10);
    h.abort();
    expect(await h.result).toMatchObject({
      status: "failed",
      error: { code: "authentication_cancelled" },
    });
  });

  it("maps a host `aborted` outcome to authentication_cancelled", async () => {
    const h = start({ confirm: ddc(), ddc: [{ kind: "aborted" }] });
    expect(await h.result).toMatchObject({ error: { code: "authentication_cancelled" } });
  });

  it("cancels while waiting between polls", async () => {
    const h = start({ confirm: ddc(), retrieve: [ok(ddc())] });
    await h.clock.advance(1500);
    h.abort();
    expect(await h.result).toMatchObject({ error: { code: "authentication_cancelled" } });
  });

  it("cancels while the navigation fallback is waiting", async () => {
    const h = start({ confirm: redirect() });
    await h.clock.advance(5000);
    h.abort();
    expect(await h.result).toMatchObject({ error: { code: "authentication_cancelled" } });
  });
});

describe("returnUrl", () => {
  it.each([
    ["the confirm option", { options: { returnUrl: "http://merchant.test/r" } }],
    ["the payment", { payment: { ...PAYMENT, returnUrl: "javascript:alert(1)" } }],
  ])(
    "throws return_url_invalid for an invalid returnUrl from %s, before confirming",
    async (label, extra) => {
      const h = start({ confirm: redirect(), ...extra });
      await expect(h.result).rejects.toMatchObject({
        name: "IntegrationError",
        code: "return_url_invalid",
      });
      expect(h.confirms).toEqual([]);
      expect(flowEnds(h.events)).toBe(1);
      expect(logged(h, "security.url_rejected")).toEqual([
        { context: "return_url", reason: "scheme" },
      ]);
    },
  );

  it("prefers the confirm option over the payment's returnUrl", async () => {
    const h = start({
      confirm: update("succeeded"),
      options: { returnUrl: "https://other.test/r" },
    });
    await h.result;
    expect(h.confirms).toMatchObject([{ returnUrl: "https://other.test/r" }]);
  });
});

describe("telemetry", () => {
  it("never puts a URL, query string or secret into a log attribute", async () => {
    const target = `${RETURN_URL}?payment_intent_client_secret=pay_123_secret_zzz`; // gitleaks:allow
    const scenarios = [
      start({ confirm: redirect() }),
      start({ confirm: redirect("http://bank.test/?token=top-secret-token") }),
      start({
        confirm: ddc(),
        ddc: [{ kind: "message", redirectMode: "required", url: target }],
      }),
      start({
        confirm: ddc(),
        ddc: [
          {
            kind: "message",
            redirectMode: "required",
            url: "https://evil.test/?token=top-secret-token",
          },
        ],
        retrieve: [ok(update("succeeded"))],
      }),
    ];
    for (const h of scenarios) {
      await h.clock.advance(100_000);
      await h.result;
    }
    const text = JSON.stringify(scenarios.flatMap((h) => h.logs));
    expect(text).not.toMatch(
      /top-secret-token|bank\.test|ddc\.test|evil\.test|merchant\.test|secret_zzz|https?:/,
    );
  });
});
