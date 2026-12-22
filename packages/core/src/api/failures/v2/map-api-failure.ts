// Maps a failed v2 API call. A separate table from v1's: the same backend code can mean something else on v2 (`IR_01`).
import { IntegrationError } from "../../../errors/integration-error.js";
import { type ApiResponse, type ApiTransportError } from "../../http/api-client.js";
import {
  type ApiFailure,
  type BackendCodeTable,
  type ErrorMessages,
  mapApiFailureWith,
} from "../map-api-failure.js";
import { readBackendErrorCode } from "../../readers/api-error.js";

const NOT_FOUND_STATUS = 404;

// `IR_01` is every client-auth failure on v2 (wrong publishable key, secret, profile or session id) and so a mistake in the
// integration; an expired session is `IR_37` (404, the same code a wrong session id gets). `IR_06` on a request the SDK
// built is a bug of the SDK's, not the shopper's.
const V2_BY_BACKEND_CODE: BackendCodeTable = {
  IR_01: {
    integration: [
      "invalid_credential",
      "The server rejected the credential. Check the publishable key, the session's sdkAuthorization (profile and session id) and that both belong to this environment.",
    ],
  },
  IR_37: "session_expired",
  IR_04: "internal_error",
  IR_05: "internal_error",
  IR_06: "internal_error",
  IR_07: "internal_error",
};

// `pathPrefix` names the API version segment the request went to, for the one failure that depends on it.
export function mapV2ApiFailure(
  failure: ApiResponse | ApiTransportError,
  messages: ErrorMessages,
  pathPrefix: string,
): ApiFailure {
  // A 404 without the backend's error envelope is the router saying no route matched: the prefix is wrong for this backend.
  if (
    "status" in failure &&
    failure.status === NOT_FOUND_STATUS &&
    readBackendErrorCode(failure.body) === undefined
  ) {
    return {
      kind: "integration",
      error: new IntegrationError(
        "invalid_option",
        `The backend has no payment-method-session route under "/${pathPrefix}/" (HTTP 404 without an error body). Check the API version prefix of this environment.`,
      ),
    };
  }
  return mapApiFailureWith(V2_BY_BACKEND_CODE, failure, messages);
}
