// Tests for the E2 slot: latest wins, disposal, and that nothing escapes as a throw or a rejection.
import { describe, expect, it } from "vitest";

import { type ApiFailure, readSdkConfig, type SdkConfig, toOpError } from "../api/index.js";
import { err, ok, type Result } from "../lib/index.js";
import type { Logger } from "../telemetry/index.js";
import { SDK_CONFIG_BODY } from "./sdk-config-fixture.js";
import { createSdkConfigSlot } from "./sdk-config-slot.js";

const parsed = readSdkConfig(SDK_CONFIG_BODY, () => undefined);
if (parsed === undefined) throw new Error("the fake config must parse");
const config: SdkConfig = parsed;

interface Pending {
  resolve(result: Result<SdkConfig, ApiFailure>): void;
  reject(error: unknown): void;
}

function setup() {
  const pending: Pending[] = [];
  const records: { name: string; attributes: unknown }[] = [];
  const logger: Logger = {
    log: (name, attributes) => {
      records.push({ name, attributes });
    },
    flush: () => undefined,
    destroy: () => undefined,
  };
  const slot = createSdkConfigSlot({
    gateway: {
      loadSdkConfig: () =>
        new Promise((resolve, reject) => {
          pending.push({ resolve, reject });
        }),
    },
    logger,
    clock: { now: () => 5 },
  });
  return { slot, pending, records };
}

const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
};

const failure = (code: "internal_error" | "network_offline"): Result<SdkConfig, ApiFailure> =>
  err({ kind: "error", error: toOpError(code, (value) => value) });

describe("createSdkConfigSlot", () => {
  it("is pending, then ready", async () => {
    const { slot, pending, records } = setup();
    expect(slot.state()).toEqual({ status: "pending" });
    slot.start();
    pending[0]?.resolve(ok(config));
    await flush();
    expect(slot.state()).toEqual({ status: "ready", config });
    expect(records.map((record) => record.name)).toEqual(["forms.config_loaded"]);
  });

  it("becomes unavailable with the error code on a failure", async () => {
    const { slot, pending, records } = setup();
    slot.start();
    pending[0]?.resolve(failure("internal_error"));
    await flush();
    expect(slot.state()).toEqual({ status: "unavailable", reason: "internal_error" });
    expect(records).toEqual([
      { name: "forms.config_unavailable", attributes: { "error.type": "internal_error" } },
    ]);
  });

  it.each([
    { kind: "integration", value: { kind: "integration", error: new Error("x") } },
    { kind: "reconcile", value: { kind: "reconcile", backendCode: "IR_14" } },
  ] as const)("treats $kind as unavailable without throwing", async ({ value }) => {
    const { slot, pending } = setup();
    slot.start();
    pending[0]?.resolve(err(value as unknown as ApiFailure));
    await flush();
    expect(slot.state().status).toBe("unavailable");
  });

  it("lets the latest start win over an older, slower answer", async () => {
    const { slot, pending } = setup();
    slot.start();
    slot.start();
    pending[1]?.resolve(failure("network_offline"));
    await flush();
    pending[0]?.resolve(ok(config));
    await flush();
    expect(slot.state()).toEqual({ status: "unavailable", reason: "network_offline" });
  });

  it("keeps the last config when a later load fails", async () => {
    const { slot, pending } = setup();
    slot.start();
    pending[0]?.resolve(ok(config));
    await flush();
    slot.start();
    pending[1]?.resolve(failure("internal_error"));
    await flush();
    expect(slot.state()).toEqual({ status: "ready", config });
  });

  it("makes late answers no-ops after dispose() and starts nothing more", async () => {
    const { slot, pending, records } = setup();
    slot.start();
    slot.dispose();
    pending[0]?.resolve(ok(config));
    await flush();
    slot.start();
    expect(pending).toHaveLength(1);
    expect(slot.state().status).toBe("unavailable");
    expect(records).toEqual([]);
  });

  it("skip() makes no request and says why", () => {
    const { slot, pending, records } = setup();
    slot.skip("no_payment_id");
    expect(pending).toHaveLength(0);
    expect(slot.state()).toEqual({ status: "unavailable", reason: "no_payment_id" });
    expect(records).toEqual([
      { name: "forms.config_unavailable", attributes: { "error.type": "no_payment_id" } },
    ]);
  });

  it("turns a throwing gateway into unavailable and logs the class name only", async () => {
    const { slot, pending, records } = setup();
    slot.start();
    pending[0]?.reject(new TypeError("secret pay_1_secret_x in the message"));
    await flush();
    expect(slot.state()).toEqual({ status: "unavailable", reason: "unexpected_error" });
    expect(records[0]).toEqual({
      name: "exception",
      attributes: { "exception.type": "TypeError" },
    });
    expect(JSON.stringify(records)).not.toContain("pay_1_secret_x");
  });
});
