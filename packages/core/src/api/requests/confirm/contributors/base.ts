// Confirm request contributor: the fields every confirm sends.
import { CARD_ROW } from "../../../methods/registry.js";
import type { PaymentsConfirmRequestWire } from "../../../wire/payments.js";
import {
  type ConfirmMethodInput,
  type ConfirmRequestInput,
  rowOf,
} from "../confirm-request-input.js";
import type { ConfirmContributor } from "./contributor.js";

type BrowserInformationWire = PaymentsConfirmRequestWire["browser_info"];

// The only `browserColorDepth` values EMV 3DS accepts.
const COLOR_DEPTHS = [1, 4, 8, 15, 16, 24, 32, 48];

const ACCEPT_HEADER = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
const DEFAULT_COLOR_DEPTH = 24;

function toBrowserInformation(
  browserInfo: ConfirmRequestInput["browserInfo"],
  locale: string,
): BrowserInformationWire {
  return {
    user_agent: browserInfo.userAgent,
    accept_header: ACCEPT_HEADER,
    language: browserInfo.language,
    color_depth: COLOR_DEPTHS.includes(browserInfo.colorDepth)
      ? browserInfo.colorDepth
      : DEFAULT_COLOR_DEPTH,
    screen_height: browserInfo.screenHeight,
    screen_width: browserInfo.screenWidth,
    time_zone: browserInfo.timeZone,
    java_enabled: false,
    java_script_enabled: true,
    accept_language: locale,
  };
}

// The wire type: a saved card's, when the backend gave one, or the registry row's. A new card has none (the backend
// derives credit or debit from the number).
function readMethodType(method: ConfirmMethodInput): { payment_method_type: string } | undefined {
  const row = rowOf(method);
  if (row !== undefined) return { payment_method_type: row.type };
  if (method.kind === "savedCard" && method.paymentMethodType !== undefined) {
    return { payment_method_type: method.paymentMethodType };
  }
  return undefined;
}

export const baseContributor: ConfirmContributor = {
  name: "base",
  build({ input, locale }) {
    const { browserInfo, method, returnUrl } = input;
    const fragment: Pick<
      PaymentsConfirmRequestWire,
      "payment_method" | "payment_method_type" | "return_url" | "browser_info"
    > = {
      payment_method: (rowOf(method) ?? CARD_ROW).category,
      ...(returnUrl !== undefined && { return_url: returnUrl }),
      browser_info: toBrowserInformation(browserInfo, locale),
      ...readMethodType(method),
    };
    return fragment;
  },
};
