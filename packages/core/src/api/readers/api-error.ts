// Reads the backend error code out of its error envelope.
import * as z from "zod/mini";

import type { ErrorResponseWire } from "../wire/error-response.js";

// Also exported into contract-manifest.json.
export const errorEnvelopeSchema: z.ZodMiniType<ErrorResponseWire> = z.object({
  error: z.object({ code: z.string() }),
});

export function readBackendErrorCode(body: unknown): string | undefined {
  const parsed = errorEnvelopeSchema.safeParse(body);
  return parsed.success ? parsed.data.error.code : undefined;
}
