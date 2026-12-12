// Tolerant readers for 3DS: the three_ds_invoke / invoke_hidden_iframe payloads, E6 and E8 responses.
import * as z from "zod";

import type {
  ExternalAuthenticationResponseWire,
  IframeDataWire,
  PollStatusResponseWire,
  ThreeDsDataWire,
} from "../wire/index.js";
import { type ContractReporter, issuePath, readEnum } from "./tolerant.js";

/** The 3DS method result the backend is told about: Y completed, N timed out, U not applicable. */
export type MethodIndicator = "Y" | "N" | "U";

// SECURITY: the URL is the backend's and not yet checked; `data` is the 3DS method data blob. Neither is ever logged.
export interface ThreeDsMethod {
  readonly url: string;
  readonly data: string;
  // The form field name: `threeDSMethodData` or `JWT`.
  readonly fieldName: string;
  // true: the method page posts a message when done; false: the frame's load event ends it.
  readonly isMessageCompletion: boolean;
}

export interface ThreeDsInvoke {
  readonly authenticationUrl: string;
  readonly authorizeUrl?: string;
  // Absent when the backend asked for no method step.
  readonly method?: ThreeDsMethod;
}

export interface HiddenIframeInvoke {
  readonly method?: ThreeDsMethod;
}

// Only the fields the SDK reads. Not an endpoint response, so not part of the contract manifest.
const threeDsDataSchema: z.ZodType<ThreeDsDataWire> = z.looseObject({
  three_ds_authentication_url: z.string().nullish(),
  three_ds_authorize_url: z.string().nullish(),
  three_ds_method_data_submission: z.boolean().nullish(),
  three_ds_method_data: z.string().nullish(),
  three_ds_method_url: z.string().nullish(),
  three_ds_method_key: z.string().nullish(),
  consume_post_message_for_three_ds_method_completion: z.boolean().nullish(),
  three_ds_method_details: z
    .looseObject({
      three_ds_method_data_submission: z.boolean().nullish(),
      three_ds_method_data: z.string().nullish(),
      three_ds_method_url: z.string().nullish(),
      three_ds_method_key: z.string().nullish(),
      consume_post_message_for_three_ds_method_completion: z.boolean().nullish(),
    })
    .nullish(),
});

const iframeDataSchema: z.ZodType<IframeDataWire> = z.looseObject({
  three_ds_method_url: z.string().nullish(),
  three_ds_method_data_submission: z.boolean().nullish(),
  three_ds_method_data: z.string().nullish(),
  method_key: z.string().nullish(),
});

const DEFAULT_METHOD_FIELD = "threeDSMethodData";
const METHOD_FIELDS: readonly string[] = [DEFAULT_METHOD_FIELD, "JWT"];

// Only the two names the 3DS specification defines become form field names.
const methodField = (key: string | null | undefined): string =>
  key !== undefined && key !== null && METHOD_FIELDS.includes(key) ? key : DEFAULT_METHOD_FIELD;

// The method step runs only with a URL, data and the backend's go-ahead; anything less is "not applicable" (U).
function toMethod(
  method: ThreeDsDataWire,
  isMessageCompletion: boolean,
): ThreeDsMethod | undefined {
  const { three_ds_method_url: url, three_ds_method_data: data } = method;
  if (method.three_ds_method_data_submission !== true || !url || !data) return undefined;
  return { url, data, fieldName: methodField(method.three_ds_method_key), isMessageCompletion };
}

/** Reads `three_ds_data`; undefined when it is not an object or has no authentication URL. */
export function readThreeDsInvoke(data: unknown): ThreeDsInvoke | undefined {
  const parsed = threeDsDataSchema.safeParse(data);
  if (!parsed.success) return undefined;
  const wire = parsed.data;
  const authenticationUrl = wire.three_ds_authentication_url;
  if (!authenticationUrl) return undefined;
  // Newer backends nest the method fields; the flat layout is still sent by older ones.
  const details = wire.three_ds_method_details ?? wire;
  const method = toMethod(
    details,
    details.consume_post_message_for_three_ds_method_completion === true,
  );
  return {
    authenticationUrl,
    ...(wire.three_ds_authorize_url && { authorizeUrl: wire.three_ds_authorize_url }),
    ...(method && { method }),
  };
}

/** Reads `iframe_data`; undefined when it is not an object. */
export function readHiddenIframeInvoke(data: unknown): HiddenIframeInvoke | undefined {
  const parsed = iframeDataSchema.safeParse(data);
  if (!parsed.success) return undefined;
  const wire = parsed.data;
  // There is no consume flag here: the frame's load event ends the step.
  const method = toMethod({ ...wire, three_ds_method_key: wire.method_key }, false);
  return method === undefined ? {} : { method };
}

const TRANS_STATUSES = ["Y", "N", "U", "A", "C", "R", "D", "I", "S"] as const;
type TransStatus = (typeof TRANS_STATUSES)[number] | "other";

// SECURITY: carries the creq; never logged.
export interface ThreeDsAuthentication {
  readonly transStatus: TransStatus;
  readonly challenge?: {
    readonly acsUrl: string;
    readonly request: string;
    // The form field name for the creq.
    readonly fieldName: string;
  };
}

// Also exported into contract-manifest.json.
export const authenticationSchema: z.ZodType<ExternalAuthenticationResponseWire> = z.object({
  trans_status: z.string(),
  acs_url: z.string().nullish(),
  challenge_request: z.string().max(8192).nullish(),
  challenge_request_key: z.string().nullish(),
});

const DEFAULT_CHALLENGE_FIELD = "creq";
const CHALLENGE_FIELD_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;

// Returns undefined (and reports) when the response is unusable.
export function readAuthentication(
  body: unknown,
  report: ContractReporter,
): ThreeDsAuthentication | undefined {
  const parsed = authenticationSchema.safeParse(body);
  if (!parsed.success) {
    report({
      kind: "schema_mismatch",
      endpoint: "threeDsAuthentication",
      path: issuePath(parsed.error),
    });
    return undefined;
  }
  const wire = parsed.data;
  const fieldName =
    wire.challenge_request_key && CHALLENGE_FIELD_PATTERN.test(wire.challenge_request_key)
      ? wire.challenge_request_key
      : DEFAULT_CHALLENGE_FIELD;
  return {
    transStatus: readEnum(wire.trans_status, TRANS_STATUSES, {
      location: "trans_status",
      fallback: "other",
      report,
    }),
    ...(wire.acs_url &&
      wire.challenge_request && {
        challenge: { acsUrl: wire.acs_url, request: wire.challenge_request, fieldName },
      }),
  };
}

const POLL_STATUSES = ["pending", "completed", "not_found"] as const;
export type PollStatus = (typeof POLL_STATUSES)[number];

// Also exported into contract-manifest.json.
export const pollStatusSchema: z.ZodType<PollStatusResponseWire> = z.object({
  poll_id: z.string().nullish(),
  status: z.string(),
});

// An unknown status counts as pending: the poll budget still ends it.
export function readPollStatus(body: unknown, report: ContractReporter): PollStatus | undefined {
  const parsed = pollStatusSchema.safeParse(body);
  if (!parsed.success) {
    report({ kind: "schema_mismatch", endpoint: "pollStatus", path: issuePath(parsed.error) });
    return undefined;
  }
  return readEnum(parsed.data.status, POLL_STATUSES, {
    location: "poll_status",
    fallback: "pending",
    report,
  });
}
