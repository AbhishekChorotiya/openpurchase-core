// Declares each endpoint's reader schema, used to generate the contract manifest.
import type * as z from "zod/mini";

import { type EndpointSpec, ENDPOINTS } from "./endpoints.js";
import { ENDPOINTS_V2 } from "./endpoints-v2.js";
import { errorEnvelopeSchema } from "./readers/api-error.js";
import { paymentSchema } from "./readers/payment.js";
import { paymentMethodListSchema } from "./readers/payment-method-list.js";
import { paymentMethodSessionSchema } from "./readers/v2/payment-method-session.js";
import { sessionMethodListSchema } from "./readers/v2/session-method-list.js";
import { sdkConfigSchema } from "./readers/sdk-config.js";
import { postSessionTokensSchema } from "./readers/session-tokens/post-session-tokens.js";
import { sessionTokensSchema } from "./readers/session-tokens/read-session-tokens.js";
import { authenticationSchema, pollStatusSchema } from "./readers/three-ds.js";

interface VersionContract<Endpoints extends Readonly<Record<string, EndpointSpec>>> {
  readonly endpoints: Endpoints;
  readonly readers: Readonly<Partial<Record<keyof Endpoints, z.ZodMiniType>>>;
  readonly errorEnvelope: z.ZodMiniType;
}

// One contract per backend API version. Add the reader schema of every new endpoint to its version;
// packages/wire/scripts/contract-manifest.js consumes this.
export const CONTRACT: {
  readonly v1: VersionContract<typeof ENDPOINTS>;
  readonly v2: VersionContract<typeof ENDPOINTS_V2>;
} = {
  v1: {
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
  },
  v2: {
    endpoints: ENDPOINTS_V2,
    readers: {
      retrievePaymentMethodSession: paymentMethodSessionSchema,
      listPaymentMethodSessionMethods: sessionMethodListSchema,
      confirmPaymentMethodSession: paymentMethodSessionSchema,
    },
    errorEnvelope: errorEnvelopeSchema,
  },
};
