// Confirm request contributor: the fields every confirm sends.
import type { PaymentsConfirmRequestWire } from "../../../wire/index.js";
import type { ConfirmContributor } from "./contributor.js";

// The only `browserColorDepth` values EMV 3DS accepts.
const COLOR_DEPTHS = [1, 4, 8, 15, 16, 24, 32, 48];

export const baseContributor: ConfirmContributor = {
  name: "base",
  build({ input, locale }) {
    const { browserInfo, returnUrl } = input;
    const fragment: Pick<
      PaymentsConfirmRequestWire,
      "payment_method" | "return_url" | "browser_info"
    > = {
      payment_method: "card",
      ...(returnUrl !== undefined && { return_url: returnUrl }),
      browser_info: {
        user_agent: browserInfo.userAgent,
        accept_header: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        language: browserInfo.language,
        color_depth: COLOR_DEPTHS.includes(browserInfo.colorDepth) ? browserInfo.colorDepth : 24,
        screen_height: browserInfo.screenHeight,
        screen_width: browserInfo.screenWidth,
        time_zone: browserInfo.timeZone,
        java_enabled: false,
        java_script_enabled: true,
        accept_language: locale,
      },
    };
    return fragment;
  },
};
