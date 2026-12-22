// ClockPort: the time source core uses instead of Date and setTimeout.
export type TimerHandle = unknown;

// Lifecycle tables (runtime/machine.ts) read this one clock, so they share the same time source.
export interface ClockPort {
  now(): number;
  setTimeout(callback: () => void, ms: number): TimerHandle;
  clearTimeout(handle: TimerHandle): void;
}
