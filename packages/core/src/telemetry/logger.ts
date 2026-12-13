// Session-scoped logger: applies level and sampling, scrubs attributes, then hands off to the batcher.
import type { ClockPort } from "../ports/clock.js";
import type { RandomPort } from "../ports/random.js";
import type { TelemetrySendOptions, TelemetryTransportPort } from "../ports/telemetry-transport.js";
import { createBatcher } from "./batcher.js";
import { SEVERITY_NUMBERS, type TelemetryEventName, type TelemetrySeverity } from "./catalog.js";
import { type TelemetryResource, toUnixNano } from "./record.js";
import { redactAttributes } from "./redact.js";
import type { SafeAttributes } from "./safe-string.js";

// Share of DEBUG/INFO records kept, by event name (doc 08 §7); WARN and ERROR are never sampled.
const SAMPLE_RATES: Readonly<Partial<Record<TelemetryEventName, number>>> = {
  "http.client.request": 0.25,
};

// Two random bytes give a uniform value in [0, SAMPLE_RESOLUTION), compared against the rate.
const BYTE_RANGE = 256;
const SAMPLE_RESOLUTION = BYTE_RANGE * BYTE_RANGE;

function isSampledIn(random: RandomPort, rate: number): boolean {
  if (rate >= 1) return true;
  if (rate <= 0) return false;
  const [high = 0, low = 0] = random.getRandomValues(new Uint8Array(2));
  return (high * BYTE_RANGE + low) / SAMPLE_RESOLUTION < rate;
}

export interface LoggerOptions {
  readonly clock: ClockPort;
  readonly random: RandomPort;
  readonly transport: TelemetryTransportPort;
  readonly sessionId: string;
  // DEBUG only when the merchant set logLevel: 'debug' with a test key; the caller decides.
  readonly level: TelemetrySeverity;
  readonly resource: TelemetryResource;
}

export interface Logger {
  log<Name extends TelemetryEventName>(
    name: Name,
    attributes: SafeAttributes<Name>,
    severity?: TelemetrySeverity,
  ): void;
  flush(options?: TelemetrySendOptions): void;
  destroy(): void;
}

export function createLogger(options: LoggerOptions): Logger {
  const { clock, random, transport, sessionId, level } = options;
  const minimumSeverity = SEVERITY_NUMBERS[level];
  const batcher = createBatcher({
    clock,
    transport,
    // `session.id` is SDK-generated; set after scrubbing so a uuid is never mistaken for a PAN.
    resource: { ...redactAttributes(options.resource), "session.id": sessionId },
  });
  let isDestroyed = false;

  return {
    log(name, attributes, severity = "INFO") {
      if (isDestroyed) return;
      const severityNumber = SEVERITY_NUMBERS[severity];
      if (severityNumber < minimumSeverity) return;
      if (severityNumber < SEVERITY_NUMBERS.WARN && !isSampledIn(random, SAMPLE_RATES[name] ?? 1))
        return;
      batcher.add({
        timeUnixNano: toUnixNano(clock.now()),
        severityNumber,
        severityText: severity,
        eventName: name,
        // SECURITY: scrub before buffering, even though the types already require safe values.
        attributes: redactAttributes(attributes),
      });
    },
    flush(flushOptions = { isUnloading: false }) {
      batcher.flush(flushOptions);
    },
    destroy() {
      if (isDestroyed) return;
      isDestroyed = true;
      batcher.flush({ isUnloading: false });
      batcher.destroy();
    },
  };
}
