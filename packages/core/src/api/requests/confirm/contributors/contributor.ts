// The contributor contract of the confirm request builder (doc 28 §4).
import type { PaymentsConfirmRequestWire } from "../../../wire/payments.js";
import type { ConfirmRequestInput } from "../confirm-request-input.js";

// What the form contributor left out of the body, by reason: counts only, never a path, an id or a value.
export interface WriteDrops {
  readonly policy: number;
  readonly outsideMethod: number;
  readonly blank: number;
  readonly clash: number;
}

export interface ConfirmContext {
  readonly input: ConfirmRequestInput;
  readonly locale: string;
  // Epoch milliseconds (ClockPort.now()).
  readonly now: number;
  // Told what the form contributor dropped, when it dropped anything.
  readonly onDrops?: ((drops: WriteDrops) => void) | undefined;
}

// Each contributor owns its keys, so merging fragments never overwrites; the allowlist test checks that.
export interface ConfirmContributor {
  readonly name: string;
  // Top-level keys this contributor shares with others (deep merge). A key written by two contributors
  // throws unless both declare it, and a duplicate key anywhere below it always throws.
  readonly mergeKeys?: readonly string[];
  build(context: ConfirmContext): Partial<PaymentsConfirmRequestWire> | undefined;
}
