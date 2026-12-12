// Shared input-masking helpers: digit extraction and caret mapping.
export interface MaskResult {
  readonly value: string;
  readonly caret: number;
}

/** Digits of `input`, and how many of them sit before `caret`. */
export function extractDigits(
  input: string,
  caret: number,
): { digits: string; digitsBeforeCaret: number } {
  const safeCaret = Math.min(Math.max(caret, 0), input.length);
  return {
    digits: input.replace(/\D/g, ""),
    digitsBeforeCaret: input.slice(0, safeCaret).replace(/\D/g, "").length,
  };
}
