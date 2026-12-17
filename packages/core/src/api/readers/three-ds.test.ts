// Tests for the 3DS readers: both method layouts, tolerant enums, the creq field name and the poll status.
import { describe, expect, it } from "vitest";

import {
  readAuthentication,
  readHiddenIframeInvoke,
  readPollStatus,
  readThreeDsInvoke,
} from "./three-ds.js";
import type { ContractIssue } from "../tolerant.js";

const issues: ContractIssue[] = [];
const report = (issue: ContractIssue): void => {
  issues.push(issue);
};

const METHOD = {
  three_ds_method_data_submission: true,
  three_ds_method_data: "blob",
  three_ds_method_url: "https://acs.test/m",
};

describe("readThreeDsInvoke", () => {
  it("reads the nested layout", () => {
    expect(
      readThreeDsInvoke({
        three_ds_authentication_url: "https://a.test/auth",
        three_ds_authorize_url: "https://a.test/authorize",
        three_ds_method_details: {
          ...METHOD,
          three_ds_method_key: "JWT",
          consume_post_message_for_three_ds_method_completion: true,
        },
        poll_config: { delay_in_secs: 2, frequency: 5 },
        extra: 1,
      }),
    ).toEqual({
      authenticationUrl: "https://a.test/auth",
      authorizeUrl: "https://a.test/authorize",
      method: {
        url: "https://acs.test/m",
        data: "blob",
        fieldName: "JWT",
        isMessageCompletion: true,
      },
    });
  });

  it("reads the flat layout", () => {
    expect(
      readThreeDsInvoke({ three_ds_authentication_url: "https://a.test/auth", ...METHOD }),
    ).toMatchObject({
      method: { data: "blob", fieldName: "threeDSMethodData", isMessageCompletion: false },
    });
  });

  it("prefers the nested layout when both are present", () => {
    const read = readThreeDsInvoke({
      three_ds_authentication_url: "https://a.test/auth",
      three_ds_method_url: "https://flat.test/m",
      three_ds_method_details: METHOD,
    });
    expect(read?.method?.url).toBe("https://acs.test/m");
  });

  it("treats null fields as absent", () => {
    expect(
      readThreeDsInvoke({
        three_ds_authentication_url: "https://a.test/auth",
        three_ds_authorize_url: null,
        three_ds_method_details: null,
      }),
    ).toEqual({ authenticationUrl: "https://a.test/auth" });
  });

  it.each([[undefined], [null], ["x"], [{}], [{ three_ds_authentication_url: 5 }]])(
    "returns undefined for %j",
    (data) => {
      expect(readThreeDsInvoke(data)).toBeUndefined();
    },
  );
});

describe("readHiddenIframeInvoke", () => {
  it("reads the method with the given key and the load completion", () => {
    expect(
      readHiddenIframeInvoke({ ...METHOD, method_key: "JWT", directory_server_id: "x" }),
    ).toEqual({
      method: {
        url: "https://acs.test/m",
        data: "blob",
        fieldName: "JWT",
        isMessageCompletion: false,
      },
    });
  });

  it("has no method when submission is off", () => {
    expect(readHiddenIframeInvoke({ ...METHOD, three_ds_method_data_submission: false })).toEqual(
      {},
    );
  });

  it("returns undefined for a payload that is not an object", () => {
    expect(readHiddenIframeInvoke(undefined)).toBeUndefined();
    expect(readHiddenIframeInvoke("x")).toBeUndefined();
  });
});

describe("readAuthentication", () => {
  it("reads a challenge with the creq field name", () => {
    expect(
      readAuthentication(
        {
          trans_status: "C",
          acs_url: "https://acs.test/c",
          challenge_request: "creq-blob",
          challenge_request_key: "creq",
          three_ds_requestor_url: "https://m.test",
        },
        report,
      ),
    ).toEqual({
      transStatus: "C",
      challenge: { acsUrl: "https://acs.test/c", request: "creq-blob", fieldName: "creq" },
    });
  });

  it("falls back to creq for an unsafe field name", () => {
    const read = readAuthentication(
      {
        trans_status: "C",
        acs_url: "https://a.test/",
        challenge_request: "x",
        challenge_request_key: 'a b"',
      },
      report,
    );
    expect(read?.challenge?.fieldName).toBe("creq");
  });

  it("has no challenge unless both the URL and the request are present", () => {
    expect(readAuthentication({ trans_status: "C", acs_url: "https://a.test/" }, report)).toEqual({
      transStatus: "C",
    });
  });

  it("maps an unknown trans_status to other and reports it", () => {
    issues.length = 0;
    expect(readAuthentication({ trans_status: "Z" }, report)?.transStatus).toBe("other");
    expect(issues).toEqual([{ kind: "unknown_value", location: "trans_status", value: "Z" }]);
  });

  it("rejects an oversized creq and a missing trans_status, reporting the path only", () => {
    issues.length = 0;
    expect(
      readAuthentication({ trans_status: "C", challenge_request: "x".repeat(8193) }, report),
    ).toBeUndefined();
    expect(readAuthentication({}, report)).toBeUndefined();
    expect(issues).toEqual([
      { kind: "schema_mismatch", endpoint: "threeDsAuthentication", path: "challenge_request" },
      { kind: "schema_mismatch", endpoint: "threeDsAuthentication", path: "trans_status" },
    ]);
  });
});

describe("readPollStatus", () => {
  it.each(["pending", "completed", "not_found"] as const)("reads %s", (status) => {
    expect(readPollStatus({ poll_id: "p", status }, report)).toBe(status);
  });

  it("treats an unknown status as pending and reports it", () => {
    issues.length = 0;
    expect(readPollStatus({ status: "weird" }, report)).toBe("pending");
    expect(issues).toEqual([{ kind: "unknown_value", location: "poll_status", value: "weird" }]);
  });

  it("returns undefined without a status", () => {
    issues.length = 0;
    expect(readPollStatus({ poll_id: "p" }, report)).toBeUndefined();
    expect(issues).toEqual([{ kind: "schema_mismatch", endpoint: "pollStatus", path: "status" }]);
  });
});
