// Presenting a view and waiting for the customer.
import type {
  NextActionPresenter,
  NextActionView,
  PresenterOutcome,
} from "../../ports/next-action-presenter.js";
import { ABORTED, CAPPED, type Runtime } from "./abort.js";

// Shows a view and waits for the customer. The confirm deadline is paused meanwhile; `capMs` bounds the wait.
export async function present(
  runtime: Runtime,
  view: NextActionView,
  presenter: NextActionPresenter,
  capMs: number,
): Promise<PresenterOutcome | typeof ABORTED | typeof CAPPED> {
  const { context, signal, clock, logger } = runtime;
  if (signal.aborted) return ABORTED;
  const local = new AbortController();
  const state = { isCapped: false };
  const handleAbort = (): void => {
    local.abort(signal.reason);
  };
  signal.addEventListener("abort", handleAbort, { once: true });
  const capTimer = clock.setTimeout(() => {
    state.isCapped = true;
    local.abort();
  }, capMs);
  const resumeDeadline = context.deadline.pause();
  logger.log("overlay.shown", { view_type: view.type });
  try {
    const outcome = await new Promise<PresenterOutcome | typeof ABORTED>((resolve) => {
      local.signal.addEventListener("abort", () => {
        resolve(ABORTED);
      });
      // A presenter that could not show the view reports a dismissal instead of throwing.
      presenter.present(view, { signal: local.signal }).then(resolve, () => {
        resolve({ type: "dismissed", reason: "close" });
      });
    });
    if (outcome === ABORTED) return state.isCapped ? CAPPED : ABORTED;
    if (outcome.type === "dismissed") logger.log("overlay.dismissed", { reason: outcome.reason });
    return outcome;
  } finally {
    clock.clearTimeout(capTimer);
    signal.removeEventListener("abort", handleAbort);
    resumeDeadline();
  }
}
