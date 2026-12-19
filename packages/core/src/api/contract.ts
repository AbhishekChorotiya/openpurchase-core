// Declares each endpoint's reader schema, used to generate the contract manifest.
import type * as z from "zod/mini";

import { type EndpointId, ENDPOINTS } from "./endpoints.js";
import { errorEnvelopeSchema } from "./readers/api-error.js";
import { paymentSchema } from "./readers/payment.js";
import { paymentMethodListSchema } from "./readers/payment-method-list.js";
import { sdkConfigSchema } from "./readers/sdk-config.js";
import { postSessionTokensSchema } from "./readers/session-tokens/post-session-tokens.js";
import { sessionTokensSchema } from "./readers/session-tokens/read-session-tokens.js";
import { authenticationSchema, pollStatusSchema } from "./readers/three-ds.js";

// Add the reader schema of every new endpoint here; packages/wire/scripts/contract-manifest.js consumes this.
export const CONTRACT: {
  readonly endpoints: typeof ENDPOINTS;
  readonly readers: Readonly<Partial<Record<EndpointId, z.ZodMiniType>>>;
  readonly errorEnvelope: z.ZodMiniType;
} = {
  endpoints: ENDPOINTS,
  readers: {
    paymentMethodList: paymentMethodListSchema,
    confirmPayment: paymentSchema,
    retrievePayment: paymentSchema,
    threeDsAuthentication: authenticationSchema,
    completeAuthorize: paymentSchema,
    pollStatus: pollStatusSchema,
    sdkConfig: sdkConfigSchema,
    sessionTokens: sessionTokensSchema,
    postSessionTokens: postSessionTokensSchema,
  },
  errorEnvelope: errorEnvelopeSchema,
};
