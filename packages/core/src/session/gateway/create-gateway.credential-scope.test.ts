// Negative type tests for the credential scope: a payment-method session's credential cannot build a payments gateway, a
// payment's cannot build the session's, and neither reaches the other's transport. The compiler is the guard (ADR-043: no
// runtime refusal), so these fail the typecheck, not the run, if the types are loosened.
import { describe, expect, it } from "vitest";

import { createGateway, createTokenizationGateway } from "./create-gateway.js";
import type { PaymentMethodSessionCredential, V1Credential } from "../../api/credential.js";
import { createApiClient, createV2ApiClient } from "../../api/http/api-client.js";
import { createV1Gateway } from "../../api/gateway/payments.js";
import { createV2TokenizationGateway } from "../../api/gateway/tokenization.js";

// Both credentials and every config they could be put into.
interface Scopes {
  readonly session: PaymentMethodSessionCredential;
  readonly payment: V1Credential;
  readonly v1Config: Parameters<typeof createV1Gateway>[0];
  readonly v2Config: Parameters<typeof createV2TokenizationGateway>[0];
  readonly factoryConfig: Parameters<typeof createGateway>[0];
  readonly tokenizationConfig: Parameters<typeof createTokenizationGateway>[0];
  readonly apiConfig: Parameters<typeof createApiClient>[0];
  readonly v2ApiConfig: Parameters<typeof createV2ApiClient>[0];
}

describe("credential scope", () => {
  it("is enforced by the parameter types", () => {
    const check = ({
      session,
      payment,
      v1Config,
      v2Config,
      factoryConfig,
      tokenizationConfig,
      apiConfig,
      v2ApiConfig,
    }: Scopes): void => {
      // @ts-expect-error a payment-method session's credential never builds a payments gateway
      createV1Gateway({ ...v1Config, credential: session });
      // @ts-expect-error nor the factory's
      createGateway({ ...factoryConfig, credential: session });
      // @ts-expect-error a payment's credential never builds the session's gateway
      createV2TokenizationGateway({ ...v2Config, credential: payment });
      // @ts-expect-error nor the factory's
      createTokenizationGateway({ ...tokenizationConfig, credential: payment });
      // @ts-expect-error the v1 transport sends `api-key` and the client secret: not for a session's credential
      createApiClient({ ...apiConfig, credential: session });
      // @ts-expect-error the v2 transport sends the token only: not for a payment's credential
      createV2ApiClient({ ...v2ApiConfig, credential: payment });
    };
    expect(typeof check).toBe("function");
  });
});
