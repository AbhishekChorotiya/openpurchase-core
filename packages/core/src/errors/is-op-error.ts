// Runtime type guard for OpError.
import { OP_ERROR_TYPES, type OpErrorCode } from "./codes.js";
import type { OpError } from "./op-error.js";

const isOpErrorCode = (code: string): code is OpErrorCode => Object.hasOwn(OP_ERROR_TYPES, code);

/** True for a `OpError`, to tell it apart from an `IntegrationError` in a `catch`. */
export function isOpError(value: unknown): value is OpError {
  if (typeof value !== "object" || value === null || value instanceof Error) return false;
  const code: unknown = Reflect.get(value, "code");
  const type: unknown = Reflect.get(value, "type");
  const message: unknown = Reflect.get(value, "message");
  return (
    typeof code === "string" &&
    isOpErrorCode(code) &&
    type === OP_ERROR_TYPES[code] &&
    typeof message === "string"
  );
}
