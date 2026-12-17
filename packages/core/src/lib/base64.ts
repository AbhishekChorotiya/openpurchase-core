// Platform-neutral base64 encoding and decoding.
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function decodeBase64Ascii(input: string): string | undefined {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  if (!/^[A-Za-z0-9+/]*$/.test(normalized) || normalized.length % 4 === 1) return undefined;

  let output = "";
  let buffer = 0;
  let bits = 0;
  for (const char of normalized) {
    buffer = ((buffer << 6) | ALPHABET.indexOf(char)) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      const byte = (buffer >> bits) & 0xff;
      if (byte > 0x7f) return undefined;
      output += String.fromCharCode(byte);
    }
  }
  return output;
}

// Standard base64 of the text's UTF-8 bytes. A lone surrogate becomes U+FFFD, as TextEncoder does.
export function encodeBase64Utf8(text: string): string {
  const bytes: number[] = [];
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    const point = code >= 0xd800 && code <= 0xdfff ? 0xfffd : code;
    if (point < 0x80) bytes.push(point);
    else if (point < 0x800) bytes.push(0xc0 | (point >> 6), 0x80 | (point & 0x3f));
    else if (point < 0x10000) {
      bytes.push(0xe0 | (point >> 12), 0x80 | ((point >> 6) & 0x3f), 0x80 | (point & 0x3f));
    } else {
      bytes.push(
        0xf0 | (point >> 18),
        0x80 | ((point >> 12) & 0x3f),
        0x80 | ((point >> 6) & 0x3f),
        0x80 | (point & 0x3f),
      );
    }
  }
  let output = "";
  for (let at = 0; at < bytes.length; at += 3) {
    const [first = 0, second, third] = bytes.slice(at, at + 3);
    const group = (first << 16) | ((second ?? 0) << 8) | (third ?? 0);
    output += ALPHABET[(group >> 18) & 63] ?? "";
    output += ALPHABET[(group >> 12) & 63] ?? "";
    output += second === undefined ? "=" : (ALPHABET[(group >> 6) & 63] ?? "");
    output += third === undefined ? "=" : (ALPHABET[group & 63] ?? "");
  }
  return output;
}
