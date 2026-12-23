// Tests for the frame every payment flow shares: the start, the deadline and the flow's end.
import { describe, expect, it } from "vitest";

import { toOpError } from "../../api/failures/map-api-failure.js";
import type { PaymentSummary } from "../../domain/payment.js";
import { IntegrationError } from "../../errors/integration-error.js";
import type { Logger } from "../../telemetry/logger.js";
import { safe } from "../../telemetry/safe-string.js";
import { messagesEn } from "../gateway/create-gateway.js";
import { type FlowOptions, runFlow } from "./run-flow.js";
import type { SessionFlowEvent, SessionMachineState } from "../state/session-machine.js";
import { fakeStartGate } from "../state/start-gate.fixtures.js";

const EXPIRED = toOpError("session_expired", messagesEn);

const PAYMENT: PaymentSummary = {
  id: "pay_1",
  status: "requires_confirmation",
  amount: 1,
  kind: "payment",
};

function setup(phase: SessionMachineState = "ready") {
  const events: SessionFlowEvent[] = [];
  const logs: string[] = [];
  const logger: Logger = {
    log: (name) => {
      logs.push(name);
    },
    flush: () => undefined,
    destroy: () => undefined,
  };
  const dependencies = {
    gate: fakeStartGate(() => phase, events),
    send: (event: SessionFlowEvent) => {
      events.push(event);
    },
    clock: { now: () => 0, setTimeout: () => 0, clearTimeout: () => undefined },
    logger,
    signal: new AbortController().signal,
  };
  const options: FlowOptions = {
    kind: "confirm",
    payment: PAYMENT,
    started: { "openpurchase.payment_method.type": safe("card"), trigger: "headless" },
    refused: () => ({ status: "requires_payment_method", payment: PAYMENT, error: EXPIRED }),
  };
  return { dependencies, options, events, logs };
}

describe("runFlow", () => {
  it("answers a refused start without running the body or ending a flow", async () => {
    const { dependencies, options, events, logs } = setup("busy");
    let hasRun = false;
    const result = await runFlow(dependencies, options, () => {
      hasRun = true;
      return Promise.resolve({ status: "succeeded", payment: PAYMENT });
    });
    expect(result).toEqual({
      status: "requires_payment_method",
      payment: PAYMENT,
      error: EXPIRED,
    });
    expect(hasRun).toBe(false);
    expect(events).toEqual([]);
    expect(logs).toEqual([]);
  });

  it("starts the session machine, ends it with the result's payment and logs the outcome", async () => {
    const { dependencies, options, events, logs } = setup();
    const done = { ...PAYMENT, status: "succeeded" } as const;
    const result = await runFlow(dependencies, options, ({ handledTypes }) => {
      handledTypes.push(safe("redirect_to_url"));
      return Promise.resolve({ status: "succeeded", payment: done });
    });
    expect(result.status).toBe("succeeded");
    expect(events).toEqual([{ type: "flow.start" }, { type: "flow.end", ended: done }]);
    expect(logs).toEqual(["payment.confirm.started", "payment.confirm.completed"]);
  });

  it("ends the flow with the backend's expiry only while the payment is still open", async () => {
    const { dependencies, options, events, logs } = setup();
    await runFlow(dependencies, options, () =>
      Promise.resolve({ status: "expired", payment: PAYMENT, error: EXPIRED }),
    );
    expect(events.at(-1)).toEqual({ type: "flow.expired" });
    expect(logs.at(-1)).toBe("payment.confirm.failed");
  });

  it("ends the flow with the starting payment and rethrows when the body throws", async () => {
    const { dependencies, options, events } = setup();
    await expect(
      runFlow(dependencies, options, () =>
        Promise.reject(new IntegrationError("unknown_payment_method", "no")),
      ),
    ).rejects.toMatchObject({ code: "unknown_payment_method" });
    expect(events).toEqual([{ type: "flow.start" }, { type: "flow.end", ended: PAYMENT }]);
  });
});
