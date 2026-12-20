// A real start gate over a fake session machine: the state is whatever the test says, and the events the gate sends are recorded.
import { createStartGate, type SheetOccupancy, type StartGate } from "./start-gate.js";
import type { SessionFlowEvent, SessionMachineState } from "./session-machine.js";

const NO_SHEETS: SheetOccupancy = { isOccupied: () => false, subscribe: () => () => undefined };

export function fakeStartGate(
  phase: () => SessionMachineState,
  events: SessionFlowEvent[],
  sheets: SheetOccupancy = NO_SHEETS,
): StartGate {
  return createStartGate({
    session: {
      startRefusal: () => {
        const state = phase();
        return state === "ready" ? undefined : state;
      },
      send: (event) => {
        events.push(event);
      },
      subscribe: () => undefined,
    },
    sheets,
    onError: (error) => {
      throw error;
    },
  });
}
