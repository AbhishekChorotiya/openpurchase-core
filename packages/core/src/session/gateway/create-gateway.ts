// Builds the v1 gateway the session engine and `retrievePayment` share.
import type { ClientInfo } from "../../api/http/api-client.js";
import type { ContractIssue } from "../../api/tolerant.js";
import type { WriteDrops } from "../../api/requests/confirm/contributors/contributor.js";
import { createV1Gateway, type PaymentsGateway } from "../../api/gateway/payments.js";
import type { PaymentMethodSessionCredential, V1Credential } from "../../api/credential.js";
import {
  createV2TokenizationGateway,
  type TokenizationGateway,
} from "../../api/gateway/tokenization.js";
import { ERROR_MESSAGES_EN } from "../../errors/messages-en.js";
import type { OpErrorCode } from "../../errors/codes.js";
import type { ClockPort } from "../../ports/clock.js";
import type { DevicePort } from "../../ports/device.js";
import type { HttpPort } from "../../ports/http.js";
import type { Logger } from "../../telemetry/logger.js";
import { safe } from "../../telemetry/safe-string.js";

export const messagesEn = (code: OpErrorCode): string => ERROR_MESSAGES_EN[code];

export function createGateway(config: {
  readonly publishableKey: string;
  readonly credential: V1Credential;
  readonly apiBaseUrl: string;
  readonly locale: string;
  readonly client: Pick<ClientInfo, "version" | "source" | "platform" | "hostOrigin">;
  readonly ports: {
    readonly http: HttpPort;
    readonly clock: ClockPort;
    readonly device: DevicePort;
  };
  readonly nextId: () => string;
  readonly logger: Logger;
}): PaymentsGateway {
  const { ports, logger } = config;
  return createV1Gateway({
    baseUrl: config.apiBaseUrl,
    publishableKey: config.publishableKey,
    credential: config.credential,
    client: { ...config.client, locale: config.locale, browserName: ports.device.browserName() },
    ports,
    nextId: config.nextId,
    messages: messagesEn,
    reportContract: (issue) => {
      reportContractIssue(logger, issue);
    },
    reportDrops: (drops) => {
      reportWriteDrops(logger, drops);
    },
  });
}

// The gateway of a payment-method session (v2). It takes only the session's credential, so a payment credential cannot reach
// it, and `createGateway` takes only a payment's, so the session's cannot build a `PaymentsGateway`.
export function createTokenizationGateway(config: {
  readonly credential: PaymentMethodSessionCredential;
  readonly apiBaseUrl: string;
  // The API version segment of this deployment (`v2`).
  readonly pathPrefix: string;
  readonly locale: string;
  readonly ports: { readonly http: HttpPort; readonly clock: ClockPort };
  readonly nextId: () => string;
  readonly logger: Logger;
}): TokenizationGateway {
  const { logger } = config;
  return createV2TokenizationGateway({
    baseUrl: config.apiBaseUrl,
    pathPrefix: config.pathPrefix,
    credential: config.credential,
    locale: config.locale,
    ports: config.ports,
    nextId: config.nextId,
    messages: messagesEn,
    reportContract: (issue) => {
      reportContractIssue(logger, issue);
    },
    reportDrops: (drops) => {
      reportWriteDrops(logger, drops);
    },
  });
}

function reportWriteDrops(logger: Logger, { outsideMethod, ...counts }: WriteDrops): void {
  logger.log("forms.writes_dropped", { ...counts, outside_method: outsideMethod });
}

function reportContractIssue(logger: Logger, issue: ContractIssue): void {
  // Enum values and schema paths are not PII; `safe()` still scrubs them.
  if (issue.kind === "unknown_value") {
    logger.log(
      "contract.unknown_value",
      { location: safe(issue.location), value: safe(issue.value) },
      "WARN",
    );
  } else {
    logger.log(
      "contract.schema_mismatch",
      { endpoint: safe(issue.endpoint), path: safe(issue.path) },
      "ERROR",
    );
  }
}
