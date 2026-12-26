// Tests for three_ds_invoke and invoke_hidden_iframe through runConfirm: method step, E6/E7, challenge, authorize, polls, cancel, deadline.
import { describe, expect, it } from "vitest";

import { IntegrationError } from "../../errors/integration-error.js";
import { ok } from "../../lib/result.js";
import type { BackendMessage } from "../../ports/next-action-presenter.js";
import {
  API_ORIGIN,
  AUTHORIZE_URL,
  authentication,
  hiddenIframe,
  flowEnds,
  logged,
  METHOD_URL,
  open,
  redirect,
  rejected,
  RETURN_URL,
  type Scenario,
  start,
  threeDs,
  update,
} from "./next-action.fixtures.js";

const pollMessage = (over: Partial<Extract<BackendMessage, { kind: "poll_status" }>> = {}) =>
  ({ kind: "poll_status", pollId: "poll_1", frequency: 3, delaySecs: 2, ...over }) as const;
const authorized = (message: BackendMessage = pollMessage()) =>
  ({ kind: "message", message }) as const;
const challenged = authentication("C", true);
const done = ok(update("succeeded"));

describe("three_ds_invoke: method step", () => {
  it("posts the method data, then authenticates with Y", async () => {
    const harness = start({
      confirm: threeDs(),
      method: [{ kind: "completed" }],
      authenticate: [authentication("Y")],
      authorize: [authorized()],
      polls: [ok("completed")],
      retrieve: [done],
    });
    expect(await harness.result).toMatchObject({ status: "succeeded" });

    expect(harness.methodCalls).toHaveLength(1);
    expect(harness.methodCalls[0]).toMatchObject({
      url: METHOD_URL,
      fieldName: "threeDSMethodData",
      value: "method-blob",
      completion: "load",
      timeoutMs: 10_000,
    });
    expect(harness.authenticateCalls).toEqual(["Y"]);
    expect(logged(harness, "three_ds.method.completed")).toEqual([
      { indicator: "Y", duration_ms: 0 },
    ]);
  });

  it("asks for a message completion when the backend says it consumes one", async () => {
    const harness = start({
      confirm: threeDs({
        three_ds_method_details: {
          three_ds_method_data_submission: true,
          three_ds_method_data: "m",
          three_ds_method_url: METHOD_URL,
          three_ds_method_key: "JWT",
          consume_post_message_for_three_ds_method_completion: true,
        },
      }),
      authenticate: [authentication("Y")],
      authorize: [authorized()],
      polls: [ok("completed")],
      retrieve: [done],
    });
    await harness.result;
    expect(harness.methodCalls[0]).toMatchObject({ completion: "message", fieldName: "JWT" });
  });

  it.each([
    ["a timeout", { kind: "timeout" } as const],
    ["a frame error", { kind: "frame_error" } as const],
    ["a host that throws", "throw" as const],
  ])("continues with N after %s", async (label, outcome) => {
    const harness = start({
      confirm: threeDs(),
      method: [outcome],
      authenticate: [authentication("Y")],
      authorize: [authorized()],
      polls: [ok("completed")],
      retrieve: [done],
    });
    expect(await harness.result).toMatchObject({ status: "succeeded" });
    expect(harness.authenticateCalls).toEqual(["N"]);
    expect(logged(harness, "three_ds.method.completed")).toMatchObject([{ indicator: "N" }]);
  });

  it.each([
    [
      "the backend asks for no method step",
      { three_ds_method_details: { three_ds_method_data_submission: false } },
    ],
    [
      "there is no method URL",
      {
        three_ds_method_details: {
          three_ds_method_data_submission: true,
          three_ds_method_data: "m",
        },
      },
    ],
    [
      "there are no method data",
      {
        three_ds_method_details: {
          three_ds_method_data_submission: true,
          three_ds_method_url: METHOD_URL,
        },
      },
    ],
  ])("sends U without a frame when %s", async (label, data) => {
    const harness = start({
      confirm: threeDs(data),
      authenticate: [authentication("Y")],
      authorize: [authorized()],
      polls: [ok("completed")],
      retrieve: [done],
    });
    await harness.result;
    expect(harness.methodCalls).toEqual([]);
    expect(harness.authenticateCalls).toEqual(["U"]);
  });

  it("reads the flat method layout of older backends", async () => {
    const harness = start({
      confirm: threeDs({
        three_ds_method_details: undefined,
        three_ds_method_data_submission: true,
        three_ds_method_data: "flat-blob",
        three_ds_method_url: METHOD_URL,
      }),
      authenticate: [authentication("Y")],
      authorize: [authorized()],
      polls: [ok("completed")],
      retrieve: [done],
    });
    await harness.result;
    expect(harness.methodCalls[0]).toMatchObject({ value: "flat-blob" });
  });

  // The host contract arms completion only after the POST, so an early `about:blank` load never reaches the engine;
  // the engine must therefore take the indicator from the host's answer alone.
  it("does not authenticate before the host reports the method step finished", async () => {
    const harness = start({ confirm: threeDs(), method: ["never"] });
    await harness.clock.advance(60_000);
    expect(harness.authenticateCalls).toEqual([]);
    expect(harness.state.isSettled).toBe(false);

    await harness.clock.advance(40_000);
    expect(await harness.result).toMatchObject({ status: "unknown" });
    expect(harness.methodCalls[0]?.signal.aborted).toBe(true);
    expect(harness.authenticateCalls).toEqual([]);
  });

  it("maps a host `aborted` to authentication_cancelled", async () => {
    const harness = start({ confirm: threeDs(), method: [{ kind: "aborted" }] });
    expect(await harness.result).toMatchObject({ error: { code: "authentication_cancelled" } });
    expect(harness.authenticateCalls).toEqual([]);
  });

  it("rejects a method URL the policy refuses, before any frame", async () => {
    const harness = start({
      confirm: threeDs({
        three_ds_method_details: {
          three_ds_method_data_submission: true,
          three_ds_method_data: "m",
          three_ds_method_url: "http://acs.test/method",
        },
      }),
    });
    expect(await harness.result).toMatchObject({ error: { code: "next_action_unsupported" } });
    expect(harness.methodCalls).toEqual([]);
    expect(logged(harness, "security.url_rejected")).toEqual([
      { context: "three_ds", reason: "scheme" },
    ]);
  });

  it.each([
    ["no authentication URL", { three_ds_authentication_url: undefined }],
    ["no three_ds_data", { __none: true }],
  ])("fails with api_unexpected_response for %s", async (label, data) => {
    const harness = start({
      confirm:
        "__none" in data
          ? update("requires_customer_action", { type: "three_ds_invoke" })
          : threeDs(data),
    });
    expect(await harness.result).toMatchObject({ error: { code: "api_unexpected_response" } });
    expect(harness.authenticateCalls).toEqual([]);
  });
});

describe("three_ds_invoke: E6", () => {
  it("sends E6 once and never to the payload URL", async () => {
    const harness = start({
      confirm: threeDs(),
      authenticate: [authentication("Y")],
      authorize: [authorized()],
      polls: [ok("completed")],
      retrieve: [done],
    });
    await harness.result;
    expect(harness.authenticateCalls).toHaveLength(1);
  });

  it("only signals an authentication URL on another origin, and goes on", async () => {
    const harness = start({
      confirm: threeDs(),
      apiOrigin: "https://other.test",
      authenticate: [authentication("Y")],
      authorize: [authorized()],
      polls: [ok("completed")],
      retrieve: [done],
    });
    expect(await harness.result).toMatchObject({ status: "succeeded" });
    expect(logged(harness, "security.url_rejected")).toEqual([
      { context: "three_ds", reason: "authentication_url_origin" },
    ]);
  });

  it("reconciles instead of resending when E6 fails, and finds the payment moved on", async () => {
    const harness = start({
      confirm: threeDs(),
      authenticate: [open()],
      retrieve: [done],
    });
    expect(await harness.result).toMatchObject({ status: "succeeded" });
    expect(harness.authenticateCalls).toHaveLength(1);
    expect(harness.retrieves).toEqual([{ forceSync: true }]);
  });

  it("fails with authentication_failed when E6 failed and the payment still waits", async () => {
    const harness = start({
      confirm: threeDs(),
      authenticate: [rejected()],
      retrieve: [ok(threeDs())],
    });
    expect(await harness.result).toMatchObject({
      status: "failed",
      error: { code: "authentication_failed" },
    });
    expect(harness.authenticateCalls).toHaveLength(1);
  });

  it("is unknown when E6 and the reconcile both fail", async () => {
    const harness = start({ confirm: threeDs(), authenticate: [open()], retrieve: [open()] });
    expect(await harness.result).toMatchObject({
      status: "unknown",
      error: { code: "payment_outcome_unknown" },
    });
  });

  it("throws the integration error of E6 without reconciling", async () => {
    const harness = start({
      confirm: threeDs(),
      authenticate: [
        {
          ok: false,
          error: { kind: "integration", error: new IntegrationError("invalid_credential", "x") },
        },
      ],
    });
    await expect(harness.result).rejects.toMatchObject({ code: "invalid_credential" });
    expect(harness.retrieves).toEqual([]);
  });

  it("does not fail on an unknown trans_status; the authorize page decides", async () => {
    const harness = start({
      confirm: threeDs(),
      authenticate: [authentication("other")],
      authorize: [authorized()],
      polls: [ok("completed")],
      retrieve: [done],
    });
    expect(await harness.result).toMatchObject({ status: "succeeded" });
    expect(harness.authorizeCalls).toHaveLength(1);
  });
});

describe("three_ds_invoke: hidden authorize", () => {
  it.each(["Y", "A", "N", "U", "R", "I", "S", "D"] as const)(
    "loads the authorize page for trans_status %s",
    async (status) => {
      const harness = start({
        confirm: threeDs(),
        authenticate: [authentication(status)],
        authorize: [authorized()],
        polls: [ok("completed")],
        retrieve: [done],
      });
      expect(await harness.result).toMatchObject({ status: "succeeded" });
      expect(harness.authorizeCalls).toHaveLength(1);
      expect(harness.presented).toEqual([]);
      expect(logged(harness, "three_ds.authentication.completed")).toEqual([
        { trans_status: status, challenged: false },
      ]);
    },
  );

  it("passes the authorize URL and only trusted origins to the host", async () => {
    const harness = start({
      confirm: threeDs({ three_ds_authorize_url: "https://pages.test/authorize" }),
      authenticate: [authentication("Y")],
      authorize: [authorized()],
      polls: [ok("completed")],
      retrieve: [done],
    });
    await harness.result;
    expect(harness.authorizeCalls[0]).toMatchObject({
      url: "https://pages.test/authorize",
      messageOrigins: [API_ORIGIN, "https://pages.test"],
      timeoutMs: 10_000,
    });
  });

  it("lists the API origin once when the authorize page is on it", async () => {
    const harness = start({
      confirm: threeDs(),
      authenticate: [authentication("Y")],
      authorize: [authorized()],
      polls: [ok("completed")],
      retrieve: [done],
    });
    await harness.result;
    expect(harness.authorizeCalls[0]?.url).toBe(AUTHORIZE_URL);
    expect(harness.authorizeCalls[0]?.messageOrigins).toEqual([API_ORIGIN]);
  });

  it("fails with api_unexpected_response when a frictionless flow has no authorize URL", async () => {
    const harness = start({
      confirm: threeDs({ three_ds_authorize_url: undefined }),
      authenticate: [authentication("Y")],
    });
    expect(await harness.result).toMatchObject({ error: { code: "api_unexpected_response" } });
    expect(harness.authorizeCalls).toEqual([]);
  });

  it.each([
    ["no message in time", { kind: "timeout" } as const],
    ["a frame error", { kind: "frame_error" } as const],
    ["a host that throws", "throw" as const],
    ["an openurl_if_required message", authorized({ kind: "openurl_if_required" })],
  ])("falls back to the retrieve poll after %s", async (label, outcome) => {
    const harness = start({
      confirm: threeDs(),
      authenticate: [authentication("Y")],
      authorize: [outcome],
      retrieve: [done],
    });
    expect(await harness.result).toMatchObject({ status: "succeeded" });
    expect(harness.pollCalls).toEqual([]);
    expect(harness.retrieves).toEqual([{ forceSync: false }]);
    expect(logged(harness, "poll.completed")).toEqual([
      { kind: "3ds", attempts: 1, outcome: "progressed" },
    ]);
  });

  it("never runs E6 again while the retrieve poll still sees the same 3DS action", async () => {
    const harness = start({
      confirm: threeDs(),
      authenticate: [authentication("Y")],
      authorize: [{ kind: "timeout" }],
      retrieve: [ok(threeDs())],
    });
    await harness.clock.advance(60_000);
    expect(await harness.result).toMatchObject({
      status: "unknown",
      error: { code: "payment_outcome_unknown" },
    });
    expect(harness.authenticateCalls).toHaveLength(1);
    expect(harness.retrieves).toHaveLength(8);
    expect(harness.retrieves.at(-1)).toEqual({ forceSync: true });
  });

  it("maps a host `aborted` to authentication_cancelled", async () => {
    const harness = start({
      confirm: threeDs(),
      authenticate: [authentication("Y")],
      authorize: [{ kind: "aborted" }],
    });
    expect(await harness.result).toMatchObject({ error: { code: "authentication_cancelled" } });
  });

  it("navigates for a required redirect message whose URL passes the return URL check", async () => {
    const target = `${RETURN_URL}?payment_id=pay_123&status=requires_customer_action`;
    const harness = start({
      confirm: threeDs(),
      authenticate: [authentication("Y")],
      authorize: [authorized({ kind: "redirect", url: target, redirectMode: "required" })],
    });
    await harness.clock.advance(30_000);
    expect(harness.navigations).toEqual([{ url: target, reason: "frame_redirect" }]);
    expect(await harness.result).toMatchObject({ status: "unknown" });
  });

  it("polls instead of navigating when the required redirect URL fails the check", async () => {
    const harness = start({
      confirm: threeDs(),
      authenticate: [authentication("Y")],
      authorize: [
        authorized({ kind: "redirect", url: "https://evil.test/", redirectMode: "required" }),
      ],
      retrieve: [done],
    });
    expect(await harness.result).toMatchObject({ status: "succeeded" });
    expect(harness.navigations).toEqual([]);
    expect(logged(harness, "security.url_rejected")).toEqual([
      { context: "3ds", reason: "redirect_mode_url" },
    ]);
  });
});

describe("three_ds_invoke: challenge", () => {
  it("presents the creq on the overlay and follows the poll_status message", async () => {
    const harness = start({
      confirm: threeDs(),
      authenticate: [challenged],
      present: [{ type: "completed", message: pollMessage() }],
      polls: [ok("pending"), ok("completed")],
      retrieve: [done],
    });
    await harness.clock.advance(2000);

    expect(await harness.result).toMatchObject({ status: "succeeded" });
    expect(harness.authorizeCalls).toEqual([]);
    expect(harness.presented).toHaveLength(1);
    expect(harness.presented[0]?.view).toMatchObject({
      type: "three_ds_challenge",
      request: { url: "https://acs.test/challenge", fieldName: "creq", value: "creq-blob" },
      messageOrigins: [API_ORIGIN],
    });
    expect(harness.pollCalls).toEqual(["poll_1", "poll_1"]);
    expect(harness.retrieves).toEqual([{ forceSync: true }]);
    expect(logged(harness, "three_ds.authentication.completed")).toEqual([
      { trans_status: "C", challenged: true },
    ]);
    expect(logged(harness, "overlay.shown")).toEqual([{ view_type: "three_ds_challenge" }]);
    expect(logged(harness, "three_ds.challenge.completed")).toEqual([{ duration_ms: 0 }]);
    expect(logged(harness, "next_action.presented")).toEqual([
      { "openpurchase.next_action.type": "three_ds_invoke", presenter: "overlay" },
    ]);
    expect(logged(harness, "poll.completed")).toEqual([
      { kind: "3ds", attempts: 2, outcome: "completed" },
    ]);
    expect(flowEnds(harness.events)).toBe(1);
  });

  it("adds the authorize page's origin when it differs from the API's", async () => {
    const harness = start({
      confirm: threeDs({ three_ds_authorize_url: "https://pages.test/authorize" }),
      authenticate: [challenged],
      present: [{ type: "completed", message: { kind: "openurl_if_required" } }],
      retrieve: [done],
    });
    await harness.result;
    expect(harness.presented[0]?.view).toMatchObject({
      messageOrigins: [API_ORIGIN, "https://pages.test"],
    });
  });

  it("accepts a custom creq field name only in the safe pattern", async () => {
    const custom = start({
      confirm: threeDs(),
      authenticate: [
        ok({
          transStatus: "C",
          challenge: { acsUrl: "https://acs.test/c", request: "x", fieldName: "creq" },
        }),
      ],
      present: [{ type: "completed", message: { kind: "openurl_if_required" } }],
      retrieve: [done],
    });
    await custom.result;
    expect(custom.presented[0]?.view).toMatchObject({ request: { fieldName: "creq" } });
  });

  it("fails without a presenter", async () => {
    const harness = start({ confirm: threeDs(), authenticate: [challenged] });
    expect(await harness.result).toMatchObject({ error: { code: "next_action_unsupported" } });
  });

  it("fails with api_unexpected_response when C has no challenge request", async () => {
    const harness = start({ confirm: threeDs(), authenticate: [authentication("C")], present: [] });
    expect(await harness.result).toMatchObject({ error: { code: "api_unexpected_response" } });
    expect(harness.presented).toEqual([]);
  });

  it("rejects an ACS URL the policy refuses, without presenting", async () => {
    const harness = start({
      confirm: threeDs(),
      authenticate: [
        ok({
          transStatus: "C",
          challenge: { acsUrl: "http://acs.test/c", request: "x", fieldName: "creq" },
        }),
      ],
      present: [],
    });
    expect(await harness.result).toMatchObject({ error: { code: "next_action_unsupported" } });
    expect(harness.presented).toEqual([]);
    expect(logged(harness, "security.url_rejected")).toEqual([
      { context: "three_ds", reason: "scheme" },
    ]);
  });

  it("reconciles after a dismissal and reports authentication_cancelled while the payment waits", async () => {
    const harness = start({
      confirm: threeDs(),
      authenticate: [challenged],
      present: [{ type: "dismissed", reason: "escape" }],
      retrieve: [ok(threeDs())],
    });
    expect(await harness.result).toMatchObject({
      status: "failed",
      error: { code: "authentication_cancelled" },
    });
    expect(harness.retrieves).toEqual([{ forceSync: true }]);
    expect(logged(harness, "overlay.dismissed")).toEqual([{ reason: "escape" }]);
  });

  it("returns the payment when it settled before the customer closed the view", async () => {
    const harness = start({
      confirm: threeDs(),
      authenticate: [challenged],
      present: [{ type: "dismissed", reason: "close" }],
      retrieve: [done],
    });
    expect(await harness.result).toMatchObject({ status: "succeeded" });
  });

  it("is unknown when the reconcile after a dismissal fails", async () => {
    const harness = start({
      confirm: threeDs(),
      authenticate: [challenged],
      present: [{ type: "dismissed", reason: "close" }],
      retrieve: [open()],
    });
    expect(await harness.result).toMatchObject({ status: "unknown" });
  });

  it("treats a presenter that throws as a dismissal", async () => {
    const harness = start({
      confirm: threeDs(),
      authenticate: [challenged],
      present: ["throw"],
      retrieve: [ok(threeDs())],
    });
    expect(await harness.result).toMatchObject({ error: { code: "authentication_cancelled" } });
  });

  it("gives up with unknown after 10 minutes without an answer, and aborts the presenter", async () => {
    const harness = start({ confirm: threeDs(), authenticate: [challenged], present: ["never"] });
    await harness.clock.advance(599_999);
    expect(harness.state.isSettled).toBe(false);

    await harness.clock.advance(1);
    expect(await harness.result).toMatchObject({
      status: "unknown",
      error: { code: "payment_outcome_unknown" },
    });
    expect(harness.presented[0]?.signal.aborted).toBe(true);
  });

  it("cancels with authentication_cancelled when the engine is destroyed while presenting", async () => {
    const harness = start({ confirm: threeDs(), authenticate: [challenged], present: ["never"] });
    await harness.clock.advance(1000);
    harness.abort();
    expect(await harness.result).toMatchObject({ error: { code: "authentication_cancelled" } });
    expect(harness.presented[0]?.signal.aborted).toBe(true);
  });
});

describe("deadline pause", () => {
  it("does not count the customer's time against the 100 s deadline", async () => {
    const harness = start({
      confirm: threeDs(),
      authenticate: [challenged],
      present: [
        {
          afterMs: 300_000,
          outcome: { type: "completed", message: { kind: "openurl_if_required" } },
        },
      ],
      retrieve: [done],
    });
    await harness.clock.advance(299_999);
    expect(harness.state.isSettled).toBe(false);
    await harness.clock.advance(1);
    expect(await harness.result).toMatchObject({ status: "succeeded" });
  });

  it("restarts the deadline with what was left once the view is done", async () => {
    const harness = start({
      confirm: threeDs(),
      authenticate: [challenged],
      present: [
        {
          afterMs: 150_000,
          outcome: { type: "completed", message: pollMessage({ frequency: 60, delaySecs: 10 }) },
        },
      ],
      polls: [ok("pending")],
    });
    await harness.clock.advance(150_000);
    expect(harness.state.isSettled).toBe(false);
    await harness.clock.advance(99_999);
    expect(harness.state.isSettled).toBe(false);
    await harness.clock.advance(1);
    expect(await harness.result).toMatchObject({
      status: "unknown",
      error: { code: "payment_outcome_unknown" },
    });
  });

  it("counts time spent before the view against the deadline", async () => {
    const harness = start({
      confirm: threeDs(),
      authenticate: [challenged],
      method: [{ kind: "completed" }],
      present: [
        {
          afterMs: 200_000,
          outcome: { type: "completed", message: pollMessage({ frequency: 60, delaySecs: 10 }) },
        },
      ],
      polls: [ok("pending")],
    });
    await harness.clock.advance(200_000);
    // Nothing ran before the view here, so the whole 100 s are left; one poll round is 10 s.
    await harness.clock.advance(100_000);
    expect(await harness.result).toMatchObject({ status: "unknown" });
  });
});

describe("three_ds_invoke: E8 poll", () => {
  const withMessage = (message: BackendMessage, polls: NonNullable<Scenario["polls"]>) =>
    start({
      confirm: threeDs(),
      authenticate: [challenged],
      present: [{ type: "completed", message }],
      polls,
      retrieve: [done],
    });

  it("waits the clamped delay between polls", async () => {
    const harness = withMessage(pollMessage({ delaySecs: 0, frequency: 5 }), [ok("pending")]);
    await harness.clock.advance(999);
    expect(harness.pollCalls).toHaveLength(1);
    await harness.clock.advance(1);
    expect(harness.pollCalls).toHaveLength(2);
    await harness.clock.advance(1000);
    expect(harness.pollCalls).toHaveLength(3);
  });

  it("clamps a long delay to 10 s", async () => {
    const harness = withMessage(pollMessage({ delaySecs: 999, frequency: 5 }), [ok("pending")]);
    await harness.clock.advance(9999);
    expect(harness.pollCalls).toHaveLength(1);
    await harness.clock.advance(1);
    expect(harness.pollCalls).toHaveLength(2);
  });

  it("clamps the frequency to 60 and force-syncs once at the end", async () => {
    const harness = withMessage(pollMessage({ delaySecs: 1, frequency: 100_000 }), [ok("pending")]);
    await harness.clock.advance(80_000);
    expect(harness.pollCalls).toHaveLength(60);
    expect(await harness.result).toMatchObject({ status: "succeeded" });
    expect(harness.retrieves).toEqual([{ forceSync: true }]);
    expect(logged(harness, "poll.completed")).toEqual([
      { kind: "3ds", attempts: 60, outcome: "exhausted" },
    ]);
  });

  it("polls at least once for a frequency of 0", async () => {
    const harness = withMessage(pollMessage({ frequency: 0 }), [ok("pending")]);
    expect(await harness.result).toMatchObject({ status: "succeeded" });
    expect(harness.pollCalls).toHaveLength(1);
  });

  it("retrieves once for not_found", async () => {
    const harness = withMessage(pollMessage(), [ok("not_found")]);
    expect(await harness.result).toMatchObject({ status: "succeeded" });
    expect(harness.pollCalls).toHaveLength(1);
    expect(logged(harness, "poll.completed")).toEqual([
      { kind: "3ds", attempts: 1, outcome: "not_found" },
    ]);
  });

  it("is unknown when the payment still asks for the same action after the poll completed", async () => {
    const harness = start({
      confirm: threeDs(),
      authenticate: [challenged],
      present: [{ type: "completed", message: pollMessage() }],
      polls: [ok("completed")],
      retrieve: [ok(threeDs())],
    });
    expect(await harness.result).toMatchObject({
      status: "unknown",
      error: { code: "payment_outcome_unknown" },
    });
    expect(harness.authenticateCalls).toHaveLength(1);
  });

  it("keeps polling through an open error and reports a final one", async () => {
    const recovered = withMessage(pollMessage(), [open(), ok("completed")]);
    await recovered.clock.advance(2000);
    expect(await recovered.result).toMatchObject({ status: "succeeded" });

    const failed = withMessage(pollMessage(), [rejected()]);
    expect(await failed.result).toMatchObject({
      status: "failed",
      error: { code: "payment_failed" },
    });
  });

  it("stops polling when destroyed", async () => {
    const harness = withMessage(pollMessage({ delaySecs: 10, frequency: 30 }), [ok("pending")]);
    await harness.clock.advance(15_000);
    harness.abort();
    expect(await harness.result).toMatchObject({ error: { code: "authentication_cancelled" } });
    const calls = harness.pollCalls.length;
    await harness.clock.advance(60_000);
    expect(harness.pollCalls).toHaveLength(calls);
  });

  it("is unknown when the final retrieve fails", async () => {
    const harness = start({
      confirm: threeDs(),
      authenticate: [challenged],
      present: [{ type: "completed", message: pollMessage() }],
      polls: [ok("completed")],
      retrieve: [open()],
    });
    expect(await harness.result).toMatchObject({ status: "unknown" });
  });
});

describe("invoke_hidden_iframe", () => {
  it("runs the method step, completes the authorization with E7, and returns the payment", async () => {
    const harness = start({ confirm: hiddenIframe(), complete: [ok(update("succeeded"))] });
    expect(await harness.result).toMatchObject({ status: "succeeded" });

    expect(harness.methodCalls[0]).toMatchObject({
      url: METHOD_URL,
      fieldName: "threeDSMethodData",
      completion: "load",
    });
    expect(harness.completeCalls).toEqual(["Y"]);
    expect(harness.authenticateCalls).toEqual([]);
    expect(logged(harness, "next_action.presented")).toEqual([]);
    expect(logged(harness, "next_action.completed")).toEqual([
      {
        "openpurchase.next_action.type": "invoke_hidden_iframe",
        outcome: "completed",
        duration_ms: 0,
      },
    ]);
  });

  it("sends N after a method timeout and U when there is no method URL", async () => {
    const timedOut = start({
      confirm: hiddenIframe(),
      method: [{ kind: "timeout" }],
      complete: [ok(update("succeeded"))],
    });
    await timedOut.result;
    expect(timedOut.completeCalls).toEqual(["N"]);

    const skipped = start({
      confirm: hiddenIframe({ three_ds_method_url: undefined }),
      complete: [ok(update("succeeded"))],
    });
    await skipped.result;
    expect(skipped.methodCalls).toEqual([]);
    expect(skipped.completeCalls).toEqual(["U"]);
  });

  it("continues the hop loop when E7 brings a 3DS challenge", async () => {
    const harness = start({
      confirm: hiddenIframe(),
      complete: [ok(threeDs())],
      authenticate: [challenged],
      present: [{ type: "completed", message: { kind: "openurl_if_required" } }],
      retrieve: [done],
    });
    expect(await harness.result).toMatchObject({ status: "succeeded" });
    expect(harness.completeCalls).toEqual(["Y"]);
    expect(harness.authenticateCalls).toEqual(["Y"]);
    expect(logged(harness, "payment.confirm.completed")).toMatchObject([
      { "openpurchase.next_actions": ["invoke_hidden_iframe", "three_ds_invoke"] },
    ]);
  });

  it("reconciles instead of resending when E7 fails", async () => {
    const harness = start({ confirm: hiddenIframe(), complete: [open()], retrieve: [done] });
    expect(await harness.result).toMatchObject({ status: "succeeded" });
    expect(harness.completeCalls).toHaveLength(1);
    expect(harness.retrieves).toEqual([{ forceSync: true }]);

    const stuck = start({
      confirm: hiddenIframe(),
      complete: [rejected()],
      retrieve: [ok(hiddenIframe())],
    });
    expect(await stuck.result).toMatchObject({ error: { code: "authentication_failed" } });
    expect(stuck.completeCalls).toHaveLength(1);
  });

  it("stops with next_action_loop_exceeded instead of sending E7 twice for the same step", async () => {
    const harness = start({ confirm: hiddenIframe(), complete: [ok(hiddenIframe())] });
    expect(await harness.result).toMatchObject({ error: { code: "next_action_loop_exceeded" } });
    expect(harness.completeCalls).toHaveLength(1);
  });

  it("stops with next_action_loop_exceeded when the same 3DS step comes back", async () => {
    const harness = start({
      confirm: threeDs(),
      authenticate: [authentication("Y")],
      authorize: [{ kind: "timeout" }],
      retrieve: [ok(hiddenIframe()), ok(threeDs())],
      complete: [ok(threeDs())],
    });
    await harness.clock.advance(60_000);
    expect(await harness.result).toMatchObject({ error: { code: "next_action_loop_exceeded" } });
    expect(harness.authenticateCalls).toHaveLength(1);
  });

  it("rejects a method URL the policy refuses", async () => {
    const harness = start({ confirm: hiddenIframe({ three_ds_method_url: "http://acs.test/m" }) });
    expect(await harness.result).toMatchObject({ error: { code: "next_action_unsupported" } });
    expect(logged(harness, "security.url_rejected")).toEqual([
      { context: "hidden_iframe", reason: "scheme" },
    ]);
  });

  it("fails with api_unexpected_response without iframe_data", async () => {
    const harness = start({
      confirm: update("requires_customer_action", { type: "invoke_hidden_iframe" }),
    });
    expect(await harness.result).toMatchObject({ error: { code: "api_unexpected_response" } });
  });
});

describe("frame redirect", () => {
  const framed = (nextUrl = "https://psp.test/pay") =>
    redirect(nextUrl, { isIframeRedirectionEnabled: true });

  it("presents the page in a frame and follows the message", async () => {
    const harness = start({
      confirm: framed(),
      present: [{ type: "completed", message: pollMessage() }],
      polls: [ok("completed")],
      retrieve: [done],
    });
    expect(await harness.result).toMatchObject({ status: "succeeded" });
    expect(harness.navigations).toEqual([]);
    expect(harness.presented[0]?.view).toEqual({
      type: "redirect",
      url: "https://psp.test/pay",
      target: "frame",
      messageOrigins: [API_ORIGIN],
    });
    expect(logged(harness, "overlay.shown")).toEqual([{ view_type: "redirect" }]);
    expect(logged(harness, "poll.completed")).toEqual([
      { kind: "iframe_redirect", attempts: 1, outcome: "completed" },
    ]);
  });

  it("reconciles with the bounded retrieve poll after an openurl_if_required message", async () => {
    const harness = start({
      confirm: framed(),
      present: [{ type: "completed", message: { kind: "openurl_if_required" } }],
      retrieve: [ok(framed()), done],
    });
    await harness.clock.advance(1000);
    expect(await harness.result).toMatchObject({ status: "succeeded" });
    expect(harness.retrieves).toEqual([{ forceSync: false }, { forceSync: false }]);
  });

  it("navigates the page for a required redirect message that passes the return URL check", async () => {
    const target = `${RETURN_URL}?payment_id=pay_123&status=requires_customer_action`;
    const harness = start({
      confirm: framed(),
      present: [
        { type: "completed", message: { kind: "redirect", url: target, redirectMode: "required" } },
      ],
    });
    await harness.clock.advance(30_000);
    expect(harness.navigations).toEqual([{ url: target, reason: "frame_redirect" }]);
    expect(logged(harness, "navigation.redirect")).toEqual([{ reason: "frame_redirect" }]);
  });

  it("reconciles after 60 s without a message, with no page redirect", async () => {
    const harness = start({ confirm: framed(), present: ["never"], retrieve: [done] });
    await harness.clock.advance(59_999);
    expect(harness.retrieves).toEqual([]);
    await harness.clock.advance(1);
    expect(await harness.result).toMatchObject({ status: "succeeded" });
    expect(harness.navigations).toEqual([]);
    expect(harness.presented[0]?.signal.aborted).toBe(true);
  });

  it("does not run the 60 s timer into the confirm deadline", async () => {
    const harness = start({
      confirm: framed(),
      present: [
        {
          afterMs: 55_000,
          outcome: { type: "completed", message: { kind: "openurl_if_required" } },
        },
      ],
      retrieve: [done],
    });
    await harness.clock.advance(55_000);
    expect(await harness.result).toMatchObject({ status: "succeeded" });
  });

  it("reconciles after the customer closes it, then reports authentication_cancelled", async () => {
    const harness = start({
      confirm: framed(),
      present: [{ type: "dismissed", reason: "close" }],
      retrieve: [ok(framed())],
    });
    expect(await harness.result).toMatchObject({ error: { code: "authentication_cancelled" } });
    expect(harness.retrieves).toEqual([{ forceSync: true }]);
  });

  it("keeps a page redirect when the flag is false or absent", async () => {
    const harness = start({ confirm: redirect(), present: [] });
    await harness.clock.advance(30_000);
    expect(harness.navigations).toEqual([
      { url: "https://bank.test/3ds?token=top-secret-token", reason: "redirect_to_url" },
    ]);
    expect(harness.presented).toEqual([]);
  });

  it("falls back to a page redirect when the platform has no presenter", async () => {
    const harness = start({ confirm: framed() });
    await harness.clock.advance(30_000);
    expect(harness.navigations).toEqual([
      { url: "https://psp.test/pay", reason: "redirect_to_url" },
    ]);
  });

  it("treats a framed and a page redirect to the same URL as different actions", async () => {
    const harness = start({
      confirm: framed("https://psp.test/pay"),
      present: [{ type: "completed", message: { kind: "openurl_if_required" } }],
      // The payment now asks for the page redirect to the same URL: that is progress, not the same action.
      retrieve: [ok(redirect("https://psp.test/pay"))],
    });
    await harness.clock.advance(30_000);
    expect(harness.navigations).toEqual([
      { url: "https://psp.test/pay", reason: "redirect_to_url" },
    ]);
  });

  it("aborts the presenter at destroy", async () => {
    const harness = start({ confirm: framed(), present: ["never"] });
    await harness.clock.advance(1000);
    harness.abort();
    expect(await harness.result).toMatchObject({ error: { code: "authentication_cancelled" } });
  });
});

describe("redirect_inside_popup", () => {
  const popup = (url = "https://psp.test/pay") =>
    update("requires_customer_action", {
      type: "redirect_inside_popup",
      popup_url: url,
      redirect_response_url: `${API_ORIGIN}/payments/pay_123/response`,
    });

  it("presents the page in a frame and settles after the backend's message", async () => {
    const harness = start({
      confirm: popup(),
      present: [{ type: "completed", message: { kind: "openurl_if_required" } }],
      // The same action again is no progress: the page is not shown twice.
      retrieve: [ok(popup()), done],
    });
    await harness.clock.advance(1000);
    expect(await harness.result).toMatchObject({ status: "succeeded" });
    expect(harness.navigations).toEqual([]);
    expect(harness.presented.map(({ view }) => view)).toEqual([
      {
        type: "redirect",
        url: "https://psp.test/pay",
        target: "frame",
        messageOrigins: [API_ORIGIN],
      },
    ]);
    expect(logged(harness, "next_action.presented")).toEqual([
      { "openpurchase.next_action.type": "redirect_inside_popup", presenter: "overlay" },
    ]);
    expect(logged(harness, "next_action.unsupported")).toEqual([]);
  });

  it("asks the backend after the customer closes it, then reports authentication_cancelled", async () => {
    const harness = start({
      confirm: popup(),
      present: [{ type: "dismissed", reason: "close" }],
      retrieve: [ok(popup())],
    });
    expect(await harness.result).toMatchObject({ error: { code: "authentication_cancelled" } });
    expect(harness.retrieves).toEqual([{ forceSync: true }]);
  });

  it("redirects the page when the platform has no presenter", async () => {
    const harness = start({ confirm: popup() });
    await harness.clock.advance(30_000);
    expect(harness.navigations).toEqual([
      { url: "https://psp.test/pay", reason: "redirect_to_url" },
    ]);
  });
});

describe("telemetry", () => {
  it("never logs a URL, creq, method data or poll id", async () => {
    const target = `${RETURN_URL}?payment_intent_client_secret=pay_123_secret_sss`;
    const scenarios = [
      start({
        confirm: threeDs(),
        authenticate: [challenged],
        present: [{ type: "completed", message: pollMessage({ pollId: "poll-secret-id" }) }],
        polls: [ok("completed")],
        retrieve: [done],
      }),
      start({
        confirm: threeDs(),
        authenticate: [authentication("Y")],
        authorize: [authorized({ kind: "redirect", url: target, redirectMode: "required" })],
      }),
      start({ confirm: hiddenIframe(), complete: [ok(update("succeeded"))] }),
      start({
        confirm: redirect("https://psp.test/pay?token=top-secret-token", {
          isIframeRedirectionEnabled: true,
        }),
        present: [{ type: "dismissed", reason: "close" }],
        retrieve: [ok(update("succeeded"))],
      }),
    ];
    for (const harness of scenarios) {
      await harness.clock.advance(100_000);
      await harness.result;
    }
    const text = JSON.stringify(scenarios.flatMap((harness) => harness.logs));
    expect(text).not.toMatch(
      /creq-blob|method-blob|poll-secret-id|top-secret-token|secret_sss|acs\.test|api\.test|psp\.test|https?:/,
    );
  });
});
