// Tests for readTimestamp.
import { describe, expect, it } from "vitest";

import { readTimestamp } from "./timestamp.js";

describe("readTimestamp", () => {
  it("keeps ISO 8601 UTC timestamps", () => {
    expect(readTimestamp("2026-12-07T10:00:00.000Z")).toBe("2026-12-07T10:00:00.000Z");
  });

  it("normalizes other ISO offsets to UTC", () => {
    expect(readTimestamp("2026-12-07T10:00:00+05:30")).toBe("2026-12-07T04:30:00.000Z");
  });

  it("reads the backend's primitive date-time as UTC", () => {
    expect(readTimestamp("2026-12-07 10:00:00.5")).toBe("2026-12-07T10:00:00.500Z");
    expect(readTimestamp("2026-12-07 10:00:00")).toBe("2026-12-07T10:00:00.000Z");
    expect(readTimestamp("2026-12-07 10:00:00.123456789")).toBe("2026-12-07T10:00:00.123Z");
  });

  it("returns undefined for unreadable input", () => {
    expect(readTimestamp("not a date")).toBeUndefined();
    expect(readTimestamp("2026-13-45 99:00:00")).toBeUndefined();
    expect(readTimestamp("")).toBeUndefined();
  });
});
