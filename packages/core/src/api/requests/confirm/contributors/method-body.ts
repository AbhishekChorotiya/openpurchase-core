// Confirm request contributor: the empty `payment_method_data` variant of a non-card method, from its registry row.
// The form engine's writes for the method (bank, email, ...) merge into it.
import type { ConfirmContributor } from "./contributor.js";

export const methodBodyContributor: ConfirmContributor = {
  name: "methodBody",
  mergeKeys: ["payment_method_data"],
  build({ input }) {
    if (input.method.kind !== "method") return undefined;
    return { payment_method_data: input.method.row.skeleton };
  },
};
