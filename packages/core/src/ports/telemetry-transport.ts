// TelemetryTransportPort: how telemetry batches leave the SDK.
import type { TelemetryBatch } from "../telemetry/record.js";

export interface TelemetrySendOptions {
  // True on page hide/unload (or app background on RN); the send must survive it (`keepalive`).
  readonly isUnloading: boolean;
}

// Best-effort: a rejected promise is ignored and the batch is not retried.
export interface TelemetryTransportPort {
  send(batch: TelemetryBatch, options: TelemetrySendOptions): Promise<void>;
}
