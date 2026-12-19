// Confirm request contributor: the experience of the methods the backend needs it for (the registry row says which).
import { rowOf } from "../confirm-request-input.js";
import type { ConfirmContributor } from "./contributor.js";

export const paymentExperienceContributor: ConfirmContributor = {
  name: "paymentExperience",
  build({ input }) {
    const row = rowOf(input.method);
    if (!row?.sendExperience) return undefined;
    return { payment_experience: row.wireExperience };
  },
};
