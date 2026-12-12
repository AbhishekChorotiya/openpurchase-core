// Builds the v1 gateway the session engine and `retrievePayment` share.
import {
  type ClientInfo,
  type ContractIssue,
  createV1Gateway,
  type Credential,
  type PaymentsGateway,
} from "../api/index.js";
import { ERROR_MESSAGES_EN, type OpErrorCode } from "../errors/index.js";
import type { ClockPort, DevicePort, HttpPort } from "../ports/index.js";
import { type Logger, safe } from "../telemetry/index.js";

export const messagesEn = (code: OpErrorCode): string => ERROR_MESSAGES_EN[code];

export function createGateway(config: {
  readonly publishableKey: string;
  readonly credential: Credential;
  readonly apiBaseUrl: string;
  readonly locale: string;
  readonly client: Pick<ClientInfo, "version" | "source" | "platform">;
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
  });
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
