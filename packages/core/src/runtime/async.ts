// Timing helpers (sleep, timeout, retry), all driven by ClockPort.
import type { ClockPort } from "../ports/clock.js";

// Attempt n (from 0) waits initialMs * factor**n before the next one.
export interface Backoff {
  readonly initialMs: number;
  readonly factor?: number;
  readonly maxAttempts: number;
}

interface AsyncOptions {
  readonly clock: ClockPort;
  readonly signal?: AbortSignal | undefined;
}

function sleep(ms: number, { clock, signal }: AsyncOptions): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const handleAbort = (): void => {
      clock.clearTimeout(handle);
      reject(signal?.reason);
    };
    const handle = clock.setTimeout(() => {
      signal?.removeEventListener("abort", handleAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", handleAbort, { once: true });
  });
}

// Call `clear` once the work is done, so the timer and the `parent` listener do not outlive it.
export function timeoutSignal(
  ms: number,
  { clock, signal: parent }: AsyncOptions,
): { signal: AbortSignal; clear: () => void } {
  const controller = new AbortController();
  const handleParentAbort = (): void => {
    abort(parent?.reason);
  };
  const clear = (): void => {
    clock.clearTimeout(handle);
    parent?.removeEventListener("abort", handleParentAbort);
  };
  const abort = (reason: unknown): void => {
    clear();
    controller.abort(reason);
  };
  const handle = clock.setTimeout(() => {
    abort(new TimeoutError(ms));
  }, ms);
  if (parent?.aborted) abort(parent.reason);
  else parent?.addEventListener("abort", handleParentAbort, { once: true });
  return { signal: controller.signal, clear };
}

export interface PausableDeadline {
  readonly signal: AbortSignal;
  // Stops the clock while the customer is busy (a 3DS challenge). Pauses count: the clock restarts with what was
  // left once every pause is released. Releasing the same pause again does nothing.
  pause(): () => void;
  clear(): void;
}

// Like timeoutSignal, but pausable. Call `clear` once the work is done.
export function pausableTimeoutSignal(ms: number, options: AsyncOptions): PausableDeadline {
  const { clock } = options;
  const controller = new AbortController();
  let remainingMs = ms;
  let startedAt = clock.now();
  let handle: unknown;
  let isRunning = false;
  let isDone = false;
  let pauses = 0;

  const handleParentAbort = (): void => {
    stop();
    controller.abort(options.signal?.reason);
  };
  const stop = (): void => {
    if (isRunning) clock.clearTimeout(handle);
    isRunning = false;
    isDone = true;
    options.signal?.removeEventListener("abort", handleParentAbort);
  };
  const start = (): void => {
    startedAt = clock.now();
    isRunning = true;
    handle = clock.setTimeout(() => {
      stop();
      controller.abort(new TimeoutError(ms));
    }, remainingMs);
  };

  if (options.signal?.aborted) controller.abort(options.signal.reason);
  else {
    options.signal?.addEventListener("abort", handleParentAbort, { once: true });
    start();
  }
  return {
    signal: controller.signal,
    pause() {
      pauses += 1;
      if (isRunning) {
        clock.clearTimeout(handle);
        isRunning = false;
        remainingMs = Math.max(0, remainingMs - (clock.now() - startedAt));
      }
      let isReleased = false;
      return () => {
        if (isReleased) return;
        isReleased = true;
        pauses -= 1;
        if (pauses > 0 || isRunning || isDone || controller.signal.aborted) return;
        start();
      };
    },
    clear: stop,
  };
}

export class TimeoutError extends Error {
  override readonly name = "TimeoutError";

  constructor(ms: number) {
    super(`Timed out after ${ms} ms`);
  }
}

export async function retry<T>(
  task: (attempt: number) => Promise<T>,
  options: AsyncOptions & {
    readonly backoff: Backoff;
    readonly shouldRetry?: (error: unknown) => boolean;
  },
): Promise<T> {
  const { backoff, shouldRetry = () => true } = options;
  for (let attempt = 0; ; attempt++) {
    try {
      return await task(attempt);
    } catch (error) {
      const isLastAttempt = attempt + 1 >= backoff.maxAttempts;
      if (isLastAttempt || options.signal?.aborted || !shouldRetry(error)) throw error;
      await sleep(delayFor(backoff, attempt), options);
    }
  }
}

function delayFor({ initialMs, factor = 1 }: Backoff, attempt: number): number {
  return initialMs * factor ** attempt;
}
