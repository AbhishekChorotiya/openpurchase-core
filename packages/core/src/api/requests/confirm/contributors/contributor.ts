// The contributor contract of the confirm request builder (doc 28 §4).
import type { PaymentsConfirmRequestWire } from "../../../wire/payments.js";
import type { ConfirmRequestInput } from "../confirm-request-input.js";

export interface ConfirmContext {
  readonly input: ConfirmRequestInput;
  readonly locale: string;
  // Epoch milliseconds (ClockPort.now()).
  readonly now: number;
}

// Each contributor owns its keys, so merging fragments never overwrites; the allowlist test checks that.
export interface ConfirmContributor {
  readonly name: string;
  // Top-level keys this contributor shares with others (deep merge). A key written by two contributors
  // throws unless both declare it, and a duplicate key anywhere below it always throws.
  readonly mergeKeys?: readonly string[];
  build(context: ConfirmContext): Partial<PaymentsConfirmRequestWire> | undefined;
}
