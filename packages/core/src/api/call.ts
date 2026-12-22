// The call helper both gateways share: sends one request, maps a failure, reads a success.
import { err, ok, type Result } from "../lib/result.js";
import { type ApiResponse, ApiTransportError } from "./http/api-client.js";
import { type ApiFailure, type ErrorMessages, toOpError } from "./failures/map-api-failure.js";

const isSuccessStatus = (status: number): boolean => status >= 200 && status < 300;

export interface CallerConfig {
  readonly messages: ErrorMessages;
  // Each gateway owns its error table: the one place a response or transport failure becomes an `ApiFailure`.
  readonly mapFailure: (failure: ApiResponse | ApiTransportError) => ApiFailure;
}

export type Caller = <T>(
  send: () => Promise<ApiResponse>,
  read: (body: unknown) => T | undefined,
) => Promise<Result<T, ApiFailure>>;

export function createCaller({ messages, mapFailure }: CallerConfig): Caller {
  return async (send, read) => {
    let response;
    try {
      response = await send();
    } catch (error) {
      if (error instanceof ApiTransportError) return err(mapFailure(error));
      throw error;
    }
    if (!isSuccessStatus(response.status)) return err(mapFailure(response));
    const value = read(response.body);
    if (value !== undefined) return ok(value);
    return err({
      kind: "error",
      error: toOpError("api_unexpected_response", messages, { requestId: response.requestId }),
    });
  };
}
