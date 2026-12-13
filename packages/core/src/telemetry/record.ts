// Shapes of a telemetry record and batch, plus the timestamp conversion they need.
import type { TelemetryValue } from "../ports/telemetry-transport.js";
import type { TelemetryEventName, TelemetrySeverity, TelemetrySeverityNumber } from "./catalog.js";

export type { TelemetryValue };

export interface TelemetryRecord {
  // String, not number: nanosecond precision exceeds Number.MAX_SAFE_INTEGER.
  readonly timeUnixNano: string;
  readonly severityNumber: TelemetrySeverityNumber;
  readonly severityText: TelemetrySeverity;
  readonly eventName: TelemetryEventName;
  readonly attributes: Readonly<Record<string, TelemetryValue>>;
}

export type TelemetryResource = Readonly<Record<string, TelemetryValue>>;

export interface TelemetryBatch {
  readonly resource: TelemetryResource;
  readonly records: readonly TelemetryRecord[];
}

export function toUnixNano(ms: number): string {
  // String concatenation keeps full precision; ms * 1e6 would lose it as a float.
  return `${Math.round(ms)}000000`;
}
