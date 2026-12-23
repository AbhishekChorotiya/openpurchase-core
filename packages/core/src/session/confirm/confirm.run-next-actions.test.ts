// Tests for the next-action flows through runConfirm: navigation, DDC, polling, caps, deadline and abort.
import { describe, expect, it } from "vitest";

import { err, ok } from "../../lib/result.js";
import { toOpError } from "../../api/failures/map-api-failure.js";
import {
  BANK_URL,
  ddc,
  DDC_URL,
  flowEnds,
  logged,
  open,
  PAYMENT,
  redirect,
  RETURN_URL,
  start,
  update,
} from "./next-action.fixtures.js";

describe("redirect_to_url", () => {
  it("navigates, flushes for unload, and never settles until the 30 s fallback", async () => {
    const harness = start({ confirm: redirect() });
    await harness.clock.advance(29_999);

    expect(harness.navigations).toEqual([{ url: BANK_URL, reason: "redirect_to_url" }]);
    expect(harness.flushes).toEqual([{ isUnloading: true }]);
    expect(harness.state.isSettled).toBe(false);
    expect(flowEnds(harness.events)).toBe(0);

    await harness.clock.advance(1);
    const result = await harness.result;
    expect(result).toMatchObject({ status: "unknown", error: { code: "payment_outcome_unknown" } });
    expect(flowEnds(harness.events)).toBe(1);
  });

  it("logs the presented navigation without the URL", async () => {
    const harness = start({ confirm: redirect() });
    await harness.clock.advance(30_000);
    await harness.result;

    expect(logged(harness, "next_action.received")).toEqual([
      { "openpurchase.next_action.type": "redirect_to_url" },
    ]);
    expect(logged(harness, "next_action.presented")).toEqual([
      { "openpurchase.next_action.type": "redirect_to_url", presenter: "navigation" },
    ]);
    expect(logged(harness, "navigation.redirect")).toEqual([{ reason: "redirect_to_url" }]);
    expect(logged(harness, "next_action.completed")).toEqual([
      {
        "openpurchase.next_action.type": "redirect_to_url",
        outcome: "navigation_stalled",
        duration_ms: 30_000,
      },
    ]);
    expect(logged(harness, "payment.confirm.completed")).toEqual([]);
  });

  it("fails with next_action_unsupported when the host refuses", async () => {
    const harness = start({ confirm: redirect(), isNavigationAccepted: false });
    expect(await harness.result).toMatchObject({
      status: "failed",
      error: { code: "next_action_unsupported" },
    });
    expect(flowEnds(harness.events)).toBe(1);
  });

  it.each([
    ["http", "http://bank.test/3ds", "scheme"],
    ["javascript", "javascript:alert(1)", "scheme"],
    ["credentials", "https://u:p@bank.test/3ds", "credentials"],
    ["too long", `https://bank.test/${"a".repeat(8192)}`, "length"],
    ["not a URL", "nonsense", "parse"],
  ])("rejects a %s URL without navigating", async (label, url, reason) => {
    const harness = start({ confirm: redirect(url) });
    expect(await harness.result).toMatchObject({
      status: "failed",
      error: { code: "next_action_unsupported" },
    });
    expect(harness.navigations).toEqual([]);
    expect(logged(harness, "security.url_rejected")).toEqual([
      { context: "redirect_to_url", reason },
    ]);
  });

  it("rejects the SDK origin", async () => {
    const harness = start({
      confirm: redirect("https://sdk.test/x"),
      sdkOrigin: "https://sdk.test",
    });
    await harness.result;
    expect(harness.navigations).toEqual([]);
    expect(logged(harness, "security.url_rejected")).toEqual([
      { context: "redirect_to_url", reason: "sdk_origin" },
    ]);
  });

  it("lets http://localhost through only with canUseLocalHttp", async () => {
    const blocked = start({ confirm: redirect("http://localhost:5252/mock") });
    await blocked.result;
    expect(blocked.navigations).toEqual([]);

    const allowed = start({
      confirm: redirect("http://localhost:5252/mock"),
      canUseLocalHttp: true,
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
    const harness = start({
      confirm: update("requires_customer_action", { type: "display_voucher_information" }),
    });
    expect(await harness.result).toMatchObject({
      status: "failed",
      error: { code: "next_action_unsupported" },
    });
    expect(logged(harness, "next_action.unsupported")).toEqual([
      { "openpurchase.next_action.type": "display_voucher_information" },
    ]);
    expect(harness.retrieves).toEqual([]);
    expect(flowEnds(harness.events)).toBe(1);
  });

  it("fails for a missing next_action", async () => {
    const harness = start({ confirm: update("requires_customer_action") });
    expect(await harness.result).toMatchObject({ error: { code: "next_action_unsupported" } });
    expect(logged(harness, "next_action.received")).toEqual([]);
  });

  it.each([
    ["redirect_to_url", { type: "redirect_to_url", redirect_to_url: 5 }],
    ["invoke_ddc", { type: "invoke_ddc" }],
  ])("fails with api_unexpected_response for a malformed %s", async (type, nextAction) => {
    const harness = start({ confirm: update("requires_customer_action", nextAction) });
    expect(await harness.result).toMatchObject({
      status: "failed",
      error: { code: "api_unexpected_response" },
    });
    expect(logged(harness, "contract.schema_mismatch")).toEqual([
      { endpoint: "next_action", path: type },
    ]);
  });
});

describe("invoke_ddc", () => {
  it("runs DDC, polls, and returns the settled payment", async () => {
    const harness = start({
      confirm: ddc(DDC_URL, 4000),
      ddc: [{ kind: "message", redirectMode: "if_required", url: "" }],
      retrieve: [ok(ddc(DDC_URL, 4000)), ok(update("succeeded"))],
    });
    await harness.clock.advance(1000);

    expect(await harness.result).toMatchObject({ status: "succeeded" });
    expect(harness.ddcCalls).toHaveLength(1);
    expect(harness.ddcCalls[0]).toMatchObject({ url: DDC_URL, timeoutMs: 4000 });
    expect(harness.retrieves).toEqual([{ forceSync: false }, { forceSync: false }]);
    expect(logged(harness, "next_action.completed")).toEqual([
      { "openpurchase.next_action.type": "invoke_ddc", outcome: "message", duration_ms: 0 },
    ]);
    expect(logged(harness, "next_action.presented")).toEqual([]);
    expect(logged(harness, "poll.completed")).toEqual([
      { kind: "ddc", attempts: 2, outcome: "progressed" },
    ]);
    expect(logged(harness, "payment.confirm.completed")).toEqual([
      {
        "openpurchase.payment.status": "succeeded",
        duration_ms: 1000,
        "openpurchase.next_actions": ["invoke_ddc"],
      },
    ]);
    expect(flowEnds(harness.events)).toBe(1);
  });

  it("clamps the host timeout", async () => {
    const harness = start({ confirm: ddc(DDC_URL, 999_999), retrieve: [ok(update("succeeded"))] });
    await harness.result;
    expect(harness.ddcCalls[0]?.timeoutMs).toBe(15_000);
  });

  it("navigates for a required message whose URL equals the returnUrl plus allowed params", async () => {
    const target = `${RETURN_URL}?payment_id=pay_123&status=requires_customer_action`;
    const harness = start({
      confirm: ddc(),
      ddc: [{ kind: "message", redirectMode: "required", url: target }],
    });
    await harness.clock.advance(30_000);

    expect(harness.navigations).toEqual([{ url: target, reason: "ddc_redirect" }]);
    expect(harness.retrieves).toEqual([]);
    expect(await harness.result).toMatchObject({ status: "unknown" });
    expect(logged(harness, "navigation.redirect")).toEqual([{ reason: "ddc_redirect" }]);
  });

  it("logs one completion when the navigation after a required message is refused", async () => {
    const target = `${RETURN_URL}?payment_id=pay_123&status=requires_customer_action`;
    const harness = start({
      confirm: ddc(),
      ddc: [{ kind: "message", redirectMode: "required", url: target }],
      isNavigationAccepted: false,
    });
    expect(await harness.result).toMatchObject({ error: { code: "next_action_unsupported" } });
    expect(logged(harness, "next_action.completed")).toHaveLength(1);
  });

  it.each([
    ["another origin", "https://evil.test/return"],
    ["an unknown param", `${RETURN_URL}?token=x`],
    ["a javascript URL", "javascript:alert(1)"],
  ])("does not navigate for a required message with %s, and polls instead", async (label, url) => {
    const harness = start({
      confirm: ddc(),
      ddc: [{ kind: "message", redirectMode: "required", url }],
      retrieve: [ok(update("succeeded"))],
    });
    expect(await harness.result).toMatchObject({ status: "succeeded" });
    expect(harness.navigations).toEqual([]);
    expect(logged(harness, "security.url_rejected")).toEqual([
      { context: "ddc", reason: "redirect_mode_url" },
    ]);
  });

  it.each([
    ["timeout", { kind: "timeout" } as const],
    ["frame_error", { kind: "frame_error" } as const],
    ["a host that throws", "throw" as const],
  ])("polls after %s", async (label, outcome) => {
    const harness = start({ confirm: ddc(), ddc: [outcome], retrieve: [ok(update("succeeded"))] });
    expect(await harness.result).toMatchObject({ status: "succeeded" });
    expect(harness.retrieves).toHaveLength(1);
  });

  it("rejects an iframe_url on the SDK origin before running DDC", async () => {
    const harness = start({ confirm: ddc("https://sdk.test/f"), sdkOrigin: "https://sdk.test" });
    expect(await harness.result).toMatchObject({ error: { code: "next_action_unsupported" } });
    expect(harness.ddcCalls).toEqual([]);
    expect(logged(harness, "security.url_rejected")).toEqual([
      { context: "ddc", reason: "sdk_origin" },
    ]);
  });

  it("does not re-run the same DDC while the payment still asks for it", async () => {
    const harness = start({
      confirm: ddc(),
      retrieve: [ok(ddc()), ok(ddc()), ok(ddc()), ok(update("succeeded"))],
    });
    await harness.clock.advance(60_000);

    expect(await harness.result).toMatchObject({ status: "succeeded" });
    expect(harness.ddcCalls).toHaveLength(1);
    expect(harness.retrieves).toHaveLength(4);
  });

  it("returns unknown when the poll is exhausted, force-syncing the last attempt", async () => {
    const harness = start({ confirm: ddc(), retrieve: [ok(ddc())] });
    await harness.clock.advance(60_000);

    expect(await harness.result).toMatchObject({
      status: "unknown",
      error: { code: "payment_outcome_unknown" },
    });
    expect(harness.ddcCalls).toHaveLength(1);
    expect(harness.retrieves.map((call) => call.forceSync)).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      true,
    ]);
    expect(logged(harness, "poll.completed")).toEqual([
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
    const harness = start({ confirm: ddc(), retrieve: [ok(redirect())] });
    await harness.clock.advance(30_000);

    expect(harness.navigations).toEqual([{ url: BANK_URL, reason: "redirect_to_url" }]);
    expect(await harness.result).toMatchObject({ status: "unknown" });
  });

  it("stops after five hops with next_action_loop_exceeded", async () => {
    const urls = ["a", "b", "c", "d", "e", "f"].map((name) => `https://ddc.test/${name}`);
    const harness = start({
      confirm: ddc(urls[0]),
      retrieve: urls.slice(1).map((url) => ok(ddc(url))),
    });
    await harness.clock.advance(60_000);

    expect(await harness.result).toMatchObject({
      status: "failed",
      error: { code: "next_action_loop_exceeded" },
    });
    expect(harness.ddcCalls.map((call) => call.url)).toEqual(urls.slice(0, 5));
  });
});

describe("deadline and abort", () => {
  it("returns unknown at 100 s when a DDC frame never answers", async () => {
    const harness = start({ confirm: ddc(), ddc: ["never"] });
    await harness.clock.advance(99_999);
    expect(harness.state.isSettled).toBe(false);

    await harness.clock.advance(1);
    expect(await harness.result).toMatchObject({
      status: "unknown",
      error: { code: "payment_outcome_unknown" },
    });
    expect(harness.ddcCalls[0]?.signal.aborted).toBe(true);
    expect(flowEnds(harness.events)).toBe(1);
  });

  it("returns unknown at 100 s when the poll is still waiting", async () => {
    const harness = start({ confirm: ddc(), retrieve: [open()] });
    await harness.clock.advance(100_000);
    expect(await harness.result).toMatchObject({ status: "unknown" });
  });

  it("cancels with authentication_cancelled when the engine is destroyed during DDC", async () => {
    const harness = start({ confirm: ddc(), ddc: ["never"] });
    await harness.clock.advance(10);
    harness.abort();
    expect(await harness.result).toMatchObject({
      status: "failed",
      error: { code: "authentication_cancelled" },
    });
  });

  it("maps a host `aborted` outcome to authentication_cancelled", async () => {
    const harness = start({ confirm: ddc(), ddc: [{ kind: "aborted" }] });
    expect(await harness.result).toMatchObject({ error: { code: "authentication_cancelled" } });
  });

  it("cancels while waiting between polls", async () => {
    const harness = start({ confirm: ddc(), retrieve: [ok(ddc())] });
    await harness.clock.advance(1500);
    harness.abort();
    expect(await harness.result).toMatchObject({ error: { code: "authentication_cancelled" } });
  });

  it("cancels while the navigation fallback is waiting", async () => {
    const harness = start({ confirm: redirect() });
    await harness.clock.advance(5000);
    harness.abort();
    expect(await harness.result).toMatchObject({ error: { code: "authentication_cancelled" } });
  });
});

describe("returnUrl", () => {
  it.each([
    ["the confirm option", { options: { returnUrl: "http://merchant.test/r" } }],
    ["the payment", { payment: { ...PAYMENT, returnUrl: "javascript:alert(1)" } }],
  ])(
    "throws return_url_invalid for an invalid returnUrl from %s, before confirming",
    async (label, extra) => {
      const harness = start({ confirm: redirect(), ...extra });
      await expect(harness.result).rejects.toMatchObject({
        name: "IntegrationError",
        code: "return_url_invalid",
      });
      expect(harness.confirms).toEqual([]);
      expect(flowEnds(harness.events)).toBe(1);
      expect(logged(harness, "security.url_rejected")).toEqual([
        { context: "return_url", reason: "scheme" },
      ]);
    },
  );

  it("prefers the confirm option over the payment's returnUrl", async () => {
    const harness = start({
      confirm: update("succeeded"),
      options: { returnUrl: "https://other.test/r" },
    });
    await harness.result;
    expect(harness.confirms).toMatchObject([{ returnUrl: "https://other.test/r" }]);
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
    for (const harness of scenarios) {
      await harness.clock.advance(100_000);
      await harness.result;
    }
    const text = JSON.stringify(scenarios.flatMap((harness) => harness.logs));
    expect(text).not.toMatch(
      /top-secret-token|bank\.test|ddc\.test|evil\.test|merchant\.test|secret_zzz|https?:/,
    );
  });
});
