// Buffers scrubbed records in memory and sends them in batches, enforcing the per-session limits.
import type { ClockPort, TimerHandle } from "../ports/clock.js";
import type { TelemetrySendOptions, TelemetryTransportPort } from "../ports/telemetry-transport.js";
import { SEVERITY_NUMBERS, type TelemetryEventName } from "./catalog.js";
import {
  type TelemetryBatch,
  type TelemetryRecord,
  type TelemetryResource,
  toUnixNano,
} from "./record.js";

const BATCH_SIZE = 20;
const IDLE_FLUSH_MS = 5000;
const MAX_RECORDS_PER_EVENT = 50;
const MAX_RECORDS_PER_SESSION = 500;

interface BatcherOptions {
  readonly clock: ClockPort;
  readonly transport: TelemetryTransportPort;
  readonly resource: TelemetryResource;
}

interface Batcher {
  add(record: TelemetryRecord): void;
  flush(options: TelemetrySendOptions): void;
  destroy(): void;
}

// Dropped records are counted and reported as one telemetry.dropped record in the next batch.
export function createBatcher({ clock, transport, resource }: BatcherOptions): Batcher {
  const buffer: TelemetryRecord[] = [];
  const acceptedByName = new Map<TelemetryEventName, number>();
  // Drops since the last `telemetry.dropped` record.
  const droppedByName = new Map<string, number>();
  let acceptedTotal = 0;
  let idleTimer: { readonly handle: TimerHandle } | undefined;
  let isDestroyed = false;

  const stopIdleTimer = (): void => {
    if (idleTimer) clock.clearTimeout(idleTimer.handle);
    idleTimer = undefined;
  };

  const isOverLimit = (acceptedForName: number): boolean =>
    acceptedForName >= MAX_RECORDS_PER_EVENT || acceptedTotal >= MAX_RECORDS_PER_SESSION;

  const recordDrop = (name: TelemetryEventName): void => {
    droppedByName.set(name, (droppedByName.get(name) ?? 0) + 1);
  };

  const takeDroppedRecord = (): TelemetryRecord => {
    const record: TelemetryRecord = {
      timeUnixNano: toUnixNano(clock.now()),
      severityNumber: SEVERITY_NUMBERS.WARN,
      severityText: "WARN",
      eventName: "telemetry.dropped",
      attributes: { counts: Object.fromEntries(droppedByName) },
    };
    droppedByName.clear();
    return record;
  };

  const scheduleIdleFlush = (): void => {
    stopIdleTimer();
    idleTimer = {
      handle: clock.setTimeout(() => {
        idleTimer = undefined;
        flush({ isUnloading: false });
      }, IDLE_FLUSH_MS),
    };
  };

  const flush = ({ isUnloading }: TelemetrySendOptions): void => {
    if (isDestroyed) return;
    stopIdleTimer();
    if (droppedByName.size > 0) {
      buffer.push(takeDroppedRecord());
    }
    if (buffer.length === 0) return;
    void sendQuietly(transport, { resource, records: buffer.splice(0) }, { isUnloading });
  };

  return {
    add(record) {
      if (isDestroyed) return;
      const count = acceptedByName.get(record.eventName) ?? 0;
      if (isOverLimit(count)) {
        recordDrop(record.eventName);
        return;
      }
      acceptedByName.set(record.eventName, count + 1);
      acceptedTotal++;

      buffer.push(record);

      if (record.severityNumber >= SEVERITY_NUMBERS.ERROR || buffer.length >= BATCH_SIZE) {
        flush({ isUnloading: false });
        return;
      }
      scheduleIdleFlush();
    },
    flush,
    destroy() {
      stopIdleTimer();
      buffer.length = 0;
      isDestroyed = true;
    },
  };
}

// Telemetry is best-effort: a failing transport must never break a payment flow.
async function sendQuietly(
  transport: TelemetryTransportPort,
  batch: TelemetryBatch,
  options: TelemetrySendOptions,
): Promise<void> {
  try {
    await transport.send(batch, options);
  } catch {
    // treated like a rejected send
  }
}
