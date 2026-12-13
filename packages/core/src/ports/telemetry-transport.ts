// TelemetryTransportPort: how telemetry batches leave the SDK.

export type TelemetryValue =
  | string
  | number
  | boolean
  | null
  | readonly TelemetryValue[]
  | { readonly [key: string]: TelemetryValue };

// The wire shape the port needs. telemetry's records narrow the event name and severity and stay assignable.
export interface TelemetryTransportRecord {
  readonly timeUnixNano: string;
  readonly severityNumber: number;
  readonly severityText: string;
  readonly eventName: string;
  readonly attributes: Readonly<Record<string, TelemetryValue>>;
}

export interface TelemetryTransportBatch {
  readonly resource: Readonly<Record<string, TelemetryValue>>;
  readonly records: readonly TelemetryTransportRecord[];
}

export interface TelemetrySendOptions {
  // True on page hide/unload (or app background on RN); the send must survive it (`keepalive`).
  readonly isUnloading: boolean;
}

// Best-effort: a rejected promise is ignored and the batch is not retried.
export interface TelemetryTransportPort {
  send(batch: TelemetryTransportBatch, options: TelemetrySendOptions): Promise<void>;
}
