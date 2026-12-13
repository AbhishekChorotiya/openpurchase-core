// Reads the backend error code out of its error envelope.
import * as z from "zod";

import type { ErrorResponseWire } from "../wire/error-response.js";

// Also exported into contract-manifest.json.
export const errorEnvelopeSchema: z.ZodType<ErrorResponseWire> = z.object({
  error: z.object({ code: z.string() }),
});

export function readBackendErrorCode(body: unknown): string | undefined {
  const parsed = errorEnvelopeSchema.safeParse(body);
  return parsed.success ? parsed.data.error.code : undefined;
}
