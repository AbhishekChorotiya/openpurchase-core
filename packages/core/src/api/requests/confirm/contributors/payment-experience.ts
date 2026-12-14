// Confirm request contributor: the experience of the methods the backend needs it for (the registry row says which).
import type { ConfirmContributor } from "./contributor.js";

export const paymentExperienceContributor: ConfirmContributor = {
  name: "paymentExperience",
  build({ input }) {
    const { method } = input;
    if (method.kind !== "method" || !method.row.sendExperience) return undefined;
    return { payment_experience: method.row.wireExperience };
  },
};
