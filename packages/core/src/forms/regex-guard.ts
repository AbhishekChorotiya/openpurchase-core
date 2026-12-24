// Regex safety guard for provider-supplied patterns (doc 24 section 8). Pure: no DOM, clock or logger.
// A small linear scan accepts only a safe subset; everything it cannot show to be safe is refused (and counted).
import type { RuleRef } from "./types.js";

const MAX_PATTERN_LENGTH = 512;
const COUNTED_QUANTIFIER = /^\{\d+(?:,\d*)?\}/;

interface Quantifier {
  readonly length: number;
  readonly isUnbounded: boolean;
}

/** Reads a quantifier (with its lazy `?`) at `index`, if one starts there. */
function readQuantifier(pattern: string, index: number): Quantifier | undefined {
  const ch = pattern.charAt(index);
  let length: number;
  let isUnbounded = false;
  if (ch === "*" || ch === "+") {
    length = 1;
    isUnbounded = true;
  } else if (ch === "?") {
    length = 1;
  } else if (ch === "{") {
    const match = COUNTED_QUANTIFIER.exec(pattern.slice(index));
    if (match === null) return undefined;
    length = match[0].length;
    isUnbounded = match[0].endsWith(",}");
  } else {
    return undefined;
  }
  if (pattern.charAt(index + length) === "?") length += 1;
  return { length, isUnbounded };
}

interface BodyAtom {
  readonly source: string;
  readonly isQuantified: boolean;
}

interface Frame {
  /** Atoms of this group in order (the group's own body), for the delimiter-and-class shape. */
  readonly atoms: BodyAtom[];
  /** True when the body holds a nested group or an anchor, so it is not the simple delimiter shape. */
  isComplex: boolean;
  hasQuantifier: boolean;
  hasAlternation: boolean;
  /** Previous atom of this group when it carried an unbounded quantifier. */
  previousUnbounded: string | undefined;
  /** The atom read last, waiting for a quantifier or the next token. */
  pending: string | undefined;
  pendingIsUnbounded: boolean;
  pendingIsQuantified: boolean;
}

const newFrame = (): Frame => ({
  atoms: [],
  isComplex: false,
  hasQuantifier: false,
  hasAlternation: false,
  previousUnbounded: undefined,
  pending: undefined,
  pendingIsUnbounded: false,
  pendingIsQuantified: false,
});

const ASCII_SAMPLE = Array.from(Array(128).keys(), (code) => String.fromCharCode(code));
function compileAtom(source: string): RegExp | undefined {
  for (const flags of ["u", ""]) {
    try {
      return new RegExp(`^(?:${source})$`, flags);
    } catch {
      // try the next flag set
    }
  }
  return undefined;
}

/** A literal ASCII delimiter: one plain character, or a backslash and one punctuation character (`\.`, `\-`, `\@`). */
function isLiteralDelimiter(atom: string): boolean {
  if (atom.length === 1) return atom.charCodeAt(0) < 128 && !/[\\^$.*+?()[\]{}|]/u.test(atom);
  return atom.length === 2 && atom.startsWith("\\") && /[^A-Za-z0-9]/u.test(atom.charAt(1));
}

/**
 * The one quantified-group body that is safe: a literal delimiter and a character class that cannot match it, in either
 * order (`(\.[^<>]+)*`, `([a-z]+\.)+`). Every repetition is then fixed by the delimiter, so there is one way to match.
 */
function isDelimiterBody(frame: Frame): boolean {
  if (frame.hasAlternation || frame.isComplex || frame.atoms.length !== 2) return false;
  const [first, second] = frame.atoms;
  if (first === undefined || second === undefined) return false;
  const [literal, cls] = first.source.startsWith("[") ? [second, first] : [first, second];
  return (
    !literal.isQuantified &&
    isLiteralDelimiter(literal.source) &&
    cls.source.startsWith("[") &&
    !atomsOverlap(literal.source, cls.source)
  );
}

/** True when two atoms can match a common ASCII character; unknown shapes count as overlapping (conservative). */
function atomsOverlap(a: string, b: string): boolean {
  if (a === "." || b === ".") return true;
  const first = compileAtom(a);
  const second = compileAtom(b);
  if (first === undefined || second === undefined) return true;
  return ASCII_SAMPLE.some((ch) => first.test(ch) && second.test(ch));
}

/** Reads the class that starts at `index` (`[`) and returns the index of its closing `]`, or -1. */
function classEnd(pattern: string, index: number): number {
  for (let i = index + 1; i < pattern.length; i++) {
    const ch = pattern.charAt(i);
    if (ch === "\\") i++;
    else if (ch === "]") return i;
  }
  return -1;
}

/** Length of the escape that starts at `index` (a backslash), or 0 for a refused escape (backreference). */
function escapeLength(pattern: string, index: number): number {
  const next = pattern.charAt(index + 1);
  if (next === "" || next === "k" || (next >= "1" && next <= "9")) return 0;
  if (next === "u" && /^[0-9A-Fa-f]{4}$/u.test(pattern.slice(index + 2, index + 6))) return 6;
  if (next === "x" && /^[0-9A-Fa-f]{2}$/u.test(pattern.slice(index + 2, index + 4))) return 4;
  if ((next === "p" || next === "P" || next === "u") && pattern.charAt(index + 2) === "{") {
    const close = pattern.indexOf("}", index + 2);
    return close === -1 ? 0 : close - index + 1;
  }
  return 2;
}

/** Length of the group opener at `index` (`(`), or 0 for a refused one (lookaround, inline flags). */
function groupOpenerLength(pattern: string, index: number): number {
  if (pattern.charAt(index + 1) !== "?") return 1;
  if (pattern.startsWith("?:", index + 1)) return 3;
  const named = /^\(\?<[A-Za-z_$][\w$]*>/.exec(pattern.slice(index));
  return named === null ? 0 : named[0].length;
}

// The scan reads one token at a time into the stack of open groups. Each step answers with the length of the token it
// read, or 0 when the pattern is refused.

const topFrame = (stack: readonly Frame[]): Frame => stack[stack.length - 1] ?? newFrame();

/** Moves the pending atom into history; false when it forms an unsafe sequence with the previous one. */
function flush(frame: Frame): boolean {
  const atom = frame.pending;
  if (atom === undefined) return true;
  const previous = frame.previousUnbounded;
  const isOverlapping =
    frame.pendingIsUnbounded && previous !== undefined && atomsOverlap(previous, atom);
  frame.previousUnbounded = frame.pendingIsUnbounded ? atom : undefined;
  frame.atoms.push({ source: atom, isQuantified: frame.pendingIsQuantified });
  frame.pending = undefined;
  frame.pendingIsQuantified = false;
  frame.pendingIsUnbounded = false;
  return !isOverlapping;
}

/** A character, an escape or a class: it waits for a quantifier or the next token. */
function readAtom(stack: readonly Frame[], source: string): number {
  const frame = topFrame(stack);
  if (!flush(frame)) return 0;
  frame.pending = source;
  return source.length;
}

function readEscape(stack: readonly Frame[], pattern: string, index: number): number {
  const length = escapeLength(pattern, index);
  return length === 0 ? 0 : readAtom(stack, pattern.slice(index, index + length));
}

function readClass(stack: readonly Frame[], pattern: string, index: number): number {
  const end = classEnd(pattern, index);
  return end === -1 ? 0 : readAtom(stack, pattern.slice(index, end + 1));
}

function openGroup(stack: Frame[], pattern: string, index: number): number {
  const length = groupOpenerLength(pattern, index);
  const parent = topFrame(stack);
  if (length === 0 || !flush(parent)) return 0;
  parent.isComplex = true;
  parent.previousUnbounded = undefined;
  stack.push(newFrame());
  return length;
}

/** Closes the group with its quantifier, if it has one, and hands what it held on to the group around it. */
function closeGroup(stack: Frame[], pattern: string, index: number): number {
  if (stack.length < 2 || !flush(topFrame(stack))) return 0;
  const frame = stack.pop() ?? newFrame();
  const quantifier = readQuantifier(pattern, index + 1);
  if (
    quantifier !== undefined &&
    (frame.hasQuantifier || frame.hasAlternation) &&
    !isDelimiterBody(frame)
  ) {
    return 0;
  }
  const parent = topFrame(stack);
  parent.hasQuantifier ||= frame.hasQuantifier || quantifier !== undefined;
  parent.hasAlternation ||= frame.hasAlternation;
  parent.previousUnbounded = undefined;
  return 1 + (quantifier?.length ?? 0);
}

function readAlternative(stack: readonly Frame[]): number {
  const frame = topFrame(stack);
  if (!flush(frame)) return 0;
  frame.hasAlternation = true;
  frame.previousUnbounded = undefined;
  return 1;
}

function readAnchor(stack: readonly Frame[]): number {
  const frame = topFrame(stack);
  if (!flush(frame)) return 0;
  frame.isComplex = true;
  frame.previousUnbounded = undefined;
  return 1;
}

/** A quantifier of the pending atom (refused without one), else a plain character. */
function readPlain(stack: readonly Frame[], pattern: string, index: number): number {
  const quantifier = readQuantifier(pattern, index);
  if (quantifier === undefined) return readAtom(stack, pattern.charAt(index));
  const frame = topFrame(stack);
  if (frame.pending === undefined) return 0;
  frame.hasQuantifier = true;
  frame.pendingIsUnbounded = quantifier.isUnbounded;
  frame.pendingIsQuantified = true;
  return quantifier.length;
}

function readToken(stack: Frame[], pattern: string, index: number): number {
  switch (pattern.charAt(index)) {
    case "\\":
      return readEscape(stack, pattern, index);
    case "[":
      return readClass(stack, pattern, index);
    case "(":
      return openGroup(stack, pattern, index);
    case ")":
      return closeGroup(stack, pattern, index);
    case "|":
      return readAlternative(stack);
    case "^":
    case "$":
      return readAnchor(stack);
    default:
      return readPlain(stack, pattern, index);
  }
}

/**
 * Accepts a safe subset: no backreferences, no lookarounds, no `|` or quantifier inside a quantified group, and no two
 * adjacent unbounded quantifiers over overlapping characters (`a*a*`, `\d+\d+`, `.*.*`). Conservative: some safe
 * patterns are refused, which only costs a weaker check.
 */
function isSafeSubset(pattern: string): boolean {
  const stack: Frame[] = [newFrame()];
  let index = 0;
  while (index < pattern.length) {
    const length = readToken(stack, pattern, index);
    if (length === 0) return false;
    index += length;
  }
  return stack.length === 1 && flush(topFrame(stack));
}

/**
 * Compiles a pattern that passes the guard: with the `u` flag, and without it when the pattern is not valid in unicode
 * mode (a recorded email pattern has `\"` and `\-`). `undefined` when the pattern is refused or does not compile.
 * SECURITY: the builder owns this guard so every provider's patterns pass it before a value is matched against them.
 */
export function compileSafeRegex(pattern: string): RegExp | undefined {
  if (pattern.length === 0 || pattern.length > MAX_PATTERN_LENGTH) return undefined;
  if (!isSafeSubset(pattern)) return undefined;
  for (const flags of ["u", ""]) {
    try {
      return new RegExp(pattern, flags);
    } catch {
      // retry without the unicode flag
    }
  }
  return undefined;
}

/** True when the pattern is short, inside the safe subset and compiles (with or without `u`). */
export function isSafeRegex(pattern: string): boolean {
  return compileSafeRegex(pattern) !== undefined;
}

/** Drops `regex` rules the guard refuses and counts them; other rules keep their order. */
export function guardRegexRules(rules: readonly RuleRef[]): {
  readonly rules: readonly RuleRef[];
  readonly dropped: number;
} {
  let dropped = 0;
  const kept = rules.filter((rule) => {
    if (rule.rule !== "regex" || isSafeRegex(rule.pattern)) return true;
    dropped += 1;
    return false;
  });
  return { rules: dropped === 0 ? rules : kept, dropped };
}
