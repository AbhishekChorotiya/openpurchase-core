// Tests for the E2 slot: latest wins, disposal, and that nothing escapes as a throw or a rejection.
import { describe, expect, it } from "vitest";

import { type ApiFailure, toOpError } from "../../api/failures/map-api-failure.js";
import { readSdkConfig, type SdkConfig } from "../../api/readers/sdk-config.js";
import { IntegrationError } from "../../errors/integration-error.js";
import { err, ok, type Result } from "../../lib/result.js";
import type { Logger } from "../../telemetry/logger.js";
import { SDK_CONFIG_BODY } from "../../api/readers/sdk-config.fixtures.js";
import { createSdkConfigSlot } from "./sdk-config-slot.js";

const parsed = readSdkConfig(SDK_CONFIG_BODY, () => undefined);
if (parsed === undefined) throw new Error("the fake config must parse");
const config: SdkConfig = parsed;

interface Pending {
  resolve(result: Result<SdkConfig, ApiFailure>): void;
  reject(error: unknown): void;
}

// Timers are collected; `fireTimers` runs them.
function clock() {
  return {
    now: () => 5,
    setTimeout: (callback: () => void) => {
      timers.push(callback);
      return timers.length - 1;
    },
    clearTimeout: () => undefined,
  };
}
const timers: (() => void)[] = [];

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
    clock: clock(),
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
    {
      kind: "integration",
      value: { kind: "integration", error: new IntegrationError("invalid_option", "x") },
    },
    { kind: "reconcile", value: { kind: "reconcile", backendCode: "IR_14" } },
  ] as const)("treats $kind as unavailable without throwing", async ({ value }) => {
    const { slot, pending } = setup();
    slot.start();
    pending[0]?.resolve(err(value));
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
  describe("whenSettled", () => {
    it("resolves at once when the state is not pending", async () => {
      const { slot } = setup();
      slot.skip("no_payment_id");
      await expect(slot.whenSettled(1500)).resolves.toEqual({
        status: "unavailable",
        reason: "no_payment_id",
      });
    });

    it("resolves with ready as soon as E2 answers", async () => {
      const { slot, pending } = setup();
      slot.start();
      const waiting = slot.whenSettled(1500);
      pending[0]?.resolve(ok(config));
      await expect(waiting).resolves.toEqual({ status: "ready", config });
    });

    it("resolves with pending when the cap passes first", async () => {
      timers.length = 0;
      const { slot } = setup();
      slot.start();
      const waiting = slot.whenSettled(1500);
      timers[0]?.();
      await expect(waiting).resolves.toEqual({ status: "pending" });
    });

    it("is released by dispose()", async () => {
      const { slot } = setup();
      slot.start();
      const waiting = slot.whenSettled(1500);
      slot.dispose();
      await expect(waiting).resolves.toMatchObject({ status: "unavailable" });
    });
  });

  it("makes a fresh wait outlast a reload while the old config stays readable", async () => {
    const { slot, pending } = setup();
    slot.start();
    pending[0]?.resolve(ok(config));
    await flush();
    slot.start();
    const plain = await slot.whenSettled(10);
    expect(plain).toEqual({ status: "ready", config });
    let result: unknown;
    void slot.whenSettled(10, { fresh: true }).then((state) => {
      result = state;
    });
    await flush();
    expect(result).toBeUndefined();
    pending[1]?.resolve(failure("internal_error"));
    await flush();
    expect(result).toEqual({ status: "ready", config });
  });

  it("releases a fresh wait when the reload is replaced, skipped or disposed", async () => {
    const { slot, pending } = setup();
    slot.start();
    pending[0]?.resolve(ok(config));
    await flush();
    slot.start();
    let count = 0;
    void slot.whenSettled(10, { fresh: true }).then(() => (count += 1));
    slot.start();
    pending[1]?.resolve(ok(config));
    await flush();
    expect(count).toBe(0);
    pending[2]?.resolve(ok(config));
    await flush();
    expect(count).toBe(1);
    slot.start();
    void slot.whenSettled(10, { fresh: true }).then(() => (count += 1));
    slot.dispose();
    await flush();
    expect(count).toBe(2);
  });
});
