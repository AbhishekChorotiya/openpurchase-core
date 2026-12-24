// Regex safety guard for provider-supplied patterns (doc 24 section 8). Pure: no DOM, clock or logger.
// A small linear scan accepts only a safe subset; everything it cannot show to be safe is refused (and counted).
import type { RuleRef } from "./form-contracts.js";

const MAX_PATTERN_LENGTH = 512;
// The most ways that the optional atoms, counted quantifiers and alternations of one pattern may multiply to, when the
// rest of its matching grows with the input at most linearly, and when it grows with the square of the input.
const MAX_CHOICES = 1024;
const MAX_SQUARE_CHOICES = 16;
// Without an unbounded run, a pattern that is tried once costs at most its choices times the length of a match. While a
// match stays this short, many more choices stay cheap (a phone number of optional and counted parts has 27,648).
const MAX_SHORT_CHOICES = 32_768;
const MAX_SHORT_LENGTH = 32;
const COUNTED_QUANTIFIER = /^\{(\d+)(,(\d*))?\}/;
// Without the `u` flag such an escape is a letter and then braces, which are easy to misread.
const BRACED_ESCAPE = /^\\[pPu]\{/u;
// An escape or a plain character that matches one character wherever it stands.
const PLAIN_FOLLOWER = /^(?:\\(?:[sdw]|[^A-Za-z0-9])|[^\\^$.*+?()[\]{}|])/u;

interface Quantifier {
  readonly length: number;
  readonly min: number;
  readonly max: number;
}

const ONCE: Quantifier = { length: 0, min: 1, max: 1 };

function readBounds(pattern: string, index: number): Quantifier | undefined {
  switch (pattern.charAt(index)) {
    case "*":
      return { length: 1, min: 0, max: Infinity };
    case "+":
      return { length: 1, min: 1, max: Infinity };
    case "?":
      return { length: 1, min: 0, max: 1 };
    case "{": {
      const match = COUNTED_QUANTIFIER.exec(pattern.slice(index));
      if (match === null) return undefined;
      const [text, lower, comma, upper] = match;
      const min = Number(lower);
      if (comma === undefined) return { length: text.length, min, max: min };
      return { length: text.length, min, max: upper ? Number(upper) : Infinity };
    }
    default:
      return undefined;
  }
}

/** Reads a quantifier (with its lazy `?`) at `index`, if one starts there. */
function readQuantifier(pattern: string, index: number): Quantifier | undefined {
  const bounds = readBounds(pattern, index);
  if (bounds === undefined || pattern.charAt(index + bounds.length) !== "?") return bounds;
  return { ...bounds, length: bounds.length + 1 };
}

/** One character, escape or class, and which characters it can match. */
interface Atom {
  readonly source: string;
  readonly ascii: ReadonlySet<string>;
  /** True when it may match a character outside ASCII. */
  readonly isWide: boolean;
}

const ASCII_SAMPLE = Array.from(Array(128).keys(), (code) => String.fromCharCode(code));
// The spellings that can reach past ASCII: such a character, `.`, a negated class and these escapes.
const BEYOND_ASCII = /\P{ASCII}|^\.$|^\[\^|\\(?:[sSDWpP1-9]|x(?![0-7])|u(?!00[0-7]))/u;

function toAtom(source: string, flags: string): Atom {
  try {
    const compiled = new RegExp(`^(?:${source})$`, flags);
    const ascii = new Set(ASCII_SAMPLE.filter((ch) => compiled.test(ch)));
    return { source, ascii, isWide: BEYOND_ASCII.test(source) };
  } catch {
    // An atom that does not compile on its own is taken to match anything.
    return { source, ascii: new Set(ASCII_SAMPLE), isWide: true };
  }
}

// `\s` shares no character with these by definition, which a sample of ASCII cannot show.
const NEVER_SPACE: ReadonlySet<string> = new Set(["\\S", "\\p{L}"]);

const isSpaceApart = (first: Atom, second: Atom): boolean =>
  (first.source === "\\s" && NEVER_SPACE.has(second.source)) ||
  (second.source === "\\s" && NEVER_SPACE.has(first.source));

/** True unless the two atoms cannot match a common character: ASCII is sampled, and beyond it only one side may reach. */
function isOverlapping(first: Atom, second: Atom): boolean {
  if (first.source === "." || second.source === ".") return true;
  if (first.isWide && second.isWide) return !isSpaceApart(first, second);
  return [...first.ascii].some((ch) => second.ascii.has(ch));
}

/** A literal ASCII delimiter: one plain character, or a backslash and one punctuation character (`\.`, `\-`, `\@`). */
function isLiteralDelimiter(atom: string): boolean {
  if (atom.length === 1) return atom.charCodeAt(0) < 128 && !/[\\^$.*+?()[\]{}|]/u.test(atom);
  return atom.length === 2 && atom.startsWith("\\") && /[^A-Za-z0-9]/u.test(atom.charAt(1));
}

/** An unbounded repetition that is still open: a later one might take characters from it. */
interface Run {
  /** What it can match. */
  readonly atoms: readonly Atom[];
  /** For a group, what every repetition of it holds. */
  readonly own: readonly Atom[];
  /** What must be matched between it and the point of the scan. */
  readonly after: readonly Atom[];
  /** True once it can take a mandatory atom that follows it, so where it ends is not fixed. */
  readonly isLoose: boolean;
}

const isOutside = (atom: Atom, run: Run): boolean =>
  run.atoms.every((other) => !isOverlapping(atom, other));

/**
 * A mandatory atom between two runs ends the earlier one when that run cannot match it. A loose run that ends here could
 * have ended in more than one place: that multiplies the ways to match as a pair of runs that trade does.
 */
const passAtom = (scan: Scan, runs: readonly Run[], atom: Atom): readonly Run[] =>
  runs.flatMap((run) => {
    if (!isOutside(atom, run)) return [{ ...run, after: [...run.after, atom], isLoose: true }];
    if (run.isLoose) scan.trades += 1;
    return [];
  });

/** The runs open after either of two ways through the pattern, with only what both ways must match. */
function mergeRuns(first: readonly Run[], second: readonly Run[]): readonly Run[] {
  const merged = new Map<string, Run>();
  for (const run of [...first, ...second]) {
    const key = JSON.stringify([run.atoms, run.own].map((atoms) => atoms.map((a) => a.source)));
    const found = merged.get(key);
    if (found === undefined) {
      merged.set(key, run);
      continue;
    }
    const after = run.after.filter((a) => found.after.some((b) => a.source === b.source));
    merged.set(key, { ...run, after, isLoose: run.isLoose || found.isLoose });
  }
  return [...merged.values()];
}

/** True when the two runs can trade characters: they share some, and nothing that must lie between them stops it. */
function canTrade(earlier: Run, later: Run): boolean {
  if (earlier.atoms.every((atom) => isOutside(atom, later))) return false;
  const isStopped =
    [...earlier.own, ...earlier.after].some((atom) => isOutside(atom, later)) ||
    later.own.some((atom) => isOutside(atom, earlier));
  return !isStopped;
}

interface BodyAtom {
  readonly atom: Atom;
  readonly isQuantified: boolean;
}

interface Frame {
  /** Atoms of this group in order (the group's own body), for the delimiter-and-class shape. */
  readonly body: BodyAtom[];
  /** True when the body holds a nested group or an assertion, so it is not the simple delimiter shape. */
  isComplex: boolean;
  hasQuantifier: boolean;
  hasAlternation: boolean;
  /** The most characters that a match of the group can take, with its alternatives added up. */
  length: number;
  /** The atom read last, waiting for a quantifier or the next token. */
  pending: { readonly atom: Atom; quantifier: Quantifier; isEndFixed: boolean } | undefined;
  /** All that the group can match, and what every match of it holds, nested groups included. */
  readonly atoms: Atom[];
  readonly required: Atom[];
  /** Open runs where the group starts, in the current alternative and at the ends of the earlier ones. */
  readonly entryRuns: readonly Run[];
  runs: readonly Run[];
  endedRuns: readonly Run[];
  alternatives: number;
}

const newFrame = (runs: readonly Run[]): Frame => ({
  body: [],
  isComplex: false,
  hasQuantifier: false,
  hasAlternation: false,
  length: 0,
  pending: undefined,
  atoms: [],
  required: [],
  entryRuns: runs,
  runs,
  endedRuns: [],
  alternatives: 1,
});

/**
 * The one quantified-group body that is safe: a literal delimiter and a character class that cannot match it, in either
 * order (`(\.[^<>]+)*`, `([a-z]+\.)+`). Every repetition is then fixed by the delimiter, so there is one way to match.
 */
function isDelimiterBody(frame: Frame): boolean {
  if (frame.hasAlternation || frame.isComplex || frame.body.length !== 2) return false;
  const [first, second] = frame.body;
  if (first === undefined || second === undefined) return false;
  const isClassFirst = first.atom.source.startsWith("[");
  const [literal, cls] = isClassFirst ? [second, first] : [first, second];
  return (
    !literal.isQuantified &&
    isLiteralDelimiter(literal.atom.source) &&
    cls.atom.source.startsWith("[") &&
    !isOverlapping(literal.atom, cls.atom)
  );
}

// The scan reads one token at a time into the stack of open groups. Each step answers with the length of the token it
// read, or 0 when the pattern is refused.

interface Scan {
  readonly pattern: string;
  /** The mode the pattern runs in: the same text is read as different tokens with and without the `u` flag. */
  readonly isUnicode: boolean;
  readonly stack: Frame[];
  choices: number;
  hasRun: boolean;
  /** Runs that can trade characters with an earlier one, past a mandatory atom, and loose runs that ended. */
  trades: number;
}

const topFrame = (scan: Scan): Frame => scan.stack[scan.stack.length - 1] ?? newFrame([]);

interface Repeated {
  readonly quantifier: Quantifier;
  /** Open runs before the piece, and after one match of it. */
  readonly before: readonly Run[];
  readonly once: readonly Run[];
  /** The run the piece is when its quantifier has no end. */
  readonly run: Run;
  /** True when a counted quantifier of the piece can match in one way only. */
  readonly isPinned: boolean;
}

/**
 * True when `$`, or a mandatory character that the atom cannot match, starts at `index`: a counted atom before it has one
 * length that can go on.
 */
function isEndFixed(scan: Scan, atom: Atom, index: number): boolean {
  const rest = scan.pattern.slice(index);
  if (rest.startsWith("$")) return true;
  const source = PLAIN_FOLLOWER.exec(rest)?.[0];
  if (source === undefined || readQuantifier(rest, source.length)?.min === 0) return false;
  return !isOverlapping(atom, toAtom(source, scan.isUnicode ? "u" : ""));
}

/**
 * True when the pending atom of an anchored pattern can be matched in one way only: nothing before it can be read in two
 * ways, and only one of its lengths can go on. Its bounds then multiply no choices (`^.{0,2048}$`).
 */
function isPinned(scan: Scan, frame: Frame): boolean {
  return (
    frame.pending?.isEndFixed === true &&
    scan.pattern.startsWith("^") &&
    scan.stack.length === 1 &&
    !frame.hasAlternation &&
    !scan.hasRun &&
    scan.choices === 1
  );
}

/** The open runs after a quantified atom or group; `undefined` when it makes backtracking too costly. */
function repeat(scan: Scan, piece: Repeated): readonly Run[] | undefined {
  const { quantifier, before, once, run } = piece;
  const runs = quantifier.min === 0 ? mergeRuns(before, once) : once;
  if (quantifier.max !== Infinity) {
    if (!piece.isPinned) scan.choices *= quantifier.max - quantifier.min + 1;
    return runs;
  }
  const traded = before.filter((earlier) => canTrade(earlier, run));
  // Nothing mandatory between them (`a*a*`, `a*x?a*`, `(a*)(a*)`): a chain of these has no useful bound.
  if (traded.some((earlier) => earlier.after.length === 0)) return undefined;
  if (traded.length > 0) scan.trades += 1;
  scan.hasRun = true;
  return mergeRuns(runs, [run]);
}

/** Moves the pending atom into history; false when it is refused as a repetition. */
function flush(scan: Scan): boolean {
  const frame = topFrame(scan);
  if (frame.pending === undefined) return true;
  const { atom, quantifier } = frame.pending;
  const isOneWay = isPinned(scan, frame);
  frame.pending = undefined;
  frame.body.push({ atom, isQuantified: quantifier.length > 0 });
  frame.atoms.push(atom);
  frame.length += quantifier.max;
  if (quantifier.min > 0) frame.required.push(atom);
  const before = frame.runs;
  const once = quantifier.min > 0 ? passAtom(scan, before, atom) : before;
  const run: Run = { atoms: [atom], own: [], after: [], isLoose: false };
  const runs = repeat(scan, { quantifier, before, once, run, isPinned: isOneWay });
  if (runs === undefined) return false;
  frame.runs = runs;
  return true;
}

/** A character, an escape or a class: it waits for a quantifier or the next token. */
function readAtom(scan: Scan, source: string): number {
  if (!flush(scan)) return 0;
  const atom = toAtom(source, scan.isUnicode ? "u" : "");
  topFrame(scan).pending = { atom, quantifier: ONCE, isEndFixed: false };
  return source.length;
}

const SURROGATE_PAIR = /^\\u[dD][89ABab][\dA-Fa-f]{2}\\u[dD][C-Fc-f][\dA-Fa-f]{2}/u;

/** Length of the escape that starts at `index` (a backslash), or 0 for a refused one. */
function escapeLength(scan: Scan, index: number): number {
  const text = scan.pattern.slice(index, index + 12);
  const next = text.charAt(1);
  // Backreferences; `\c` and a `\0` before a digit, whose length depends on what follows.
  if (next === "" || /^\\(?:[1-9kc]|0\d)/u.test(text)) return 0;
  if (scan.isUnicode && SURROGATE_PAIR.test(text)) return 12;
  if (/^\\u[\dA-Fa-f]{4}/u.test(text)) return 6;
  if (/^\\x[\dA-Fa-f]{2}/u.test(text)) return 4;
  if (!BRACED_ESCAPE.test(text)) return 2;
  const close = scan.pattern.indexOf("}", index + 2);
  return !scan.isUnicode || close === -1 ? 0 : close - index + 1;
}

/** `\b` and `\B` match no character, so runs on both sides of one still meet. */
function readEscape(scan: Scan, index: number): number {
  const length = escapeLength(scan, index);
  if (length === 0) return 0;
  const source = scan.pattern.slice(index, index + length);
  if (source !== "\\b" && source !== "\\B") return readAtom(scan, source);
  if (!flush(scan)) return 0;
  topFrame(scan).isComplex = true;
  return length;
}

/** Reads the class that starts at `index` (`[`), to its closing `]`. */
function readClass(scan: Scan, index: number): number {
  for (let i = index + 1; i < scan.pattern.length; i++) {
    const ch = scan.pattern.charAt(i);
    if (ch === "\\" && !scan.isUnicode && BRACED_ESCAPE.test(scan.pattern.slice(i, i + 3)))
      return 0;
    if (ch === "\\") i++;
    else if (ch === "]") return readAtom(scan, scan.pattern.slice(index, i + 1));
  }
  return 0;
}

/** Length of the group opener at `index` (`(`), or 0 for a refused one (lookaround, inline flags). */
function groupOpenerLength(pattern: string, index: number): number {
  if (pattern.charAt(index + 1) !== "?") return 1;
  if (pattern.startsWith("?:", index + 1)) return 3;
  const named = /^\(\?<[A-Za-z_$][\w$]*>/.exec(pattern.slice(index));
  return named === null ? 0 : named[0].length;
}

function openGroup(scan: Scan, index: number): number {
  const length = groupOpenerLength(scan.pattern, index);
  if (length === 0 || !flush(scan)) return 0;
  const parent = topFrame(scan);
  parent.isComplex = true;
  scan.stack.push(newFrame(parent.runs));
  return length;
}

/** Closes the group with its quantifier, if it has one, and hands what it held on to the group around it. */
function closeGroup(scan: Scan, index: number): number {
  if (scan.stack.length < 2 || !flush(scan)) return 0;
  const frame = scan.stack.pop() ?? newFrame([]);
  const found = readQuantifier(scan.pattern, index + 1);
  if (found && (frame.hasQuantifier || frame.hasAlternation) && !isDelimiterBody(frame)) return 0;
  const quantifier = found ?? ONCE;
  scan.choices *= frame.alternatives;
  const runs = repeat(scan, {
    quantifier,
    before: frame.entryRuns,
    once: mergeRuns(frame.endedRuns, frame.runs),
    run: { atoms: frame.atoms, own: frame.required, after: [], isLoose: false },
    isPinned: false,
  });
  if (runs === undefined) return 0;
  const parent = topFrame(scan);
  parent.runs = runs;
  parent.atoms.push(...frame.atoms);
  parent.length += frame.length * quantifier.max;
  if (quantifier.min > 0) parent.required.push(...frame.required);
  parent.hasQuantifier ||= frame.hasQuantifier || found !== undefined;
  parent.hasAlternation ||= frame.hasAlternation;
  return 1 + quantifier.length;
}

function readAlternative(scan: Scan): number {
  if (!flush(scan)) return 0;
  const frame = topFrame(scan);
  frame.hasAlternation = true;
  frame.alternatives += 1;
  frame.endedRuns = mergeRuns(frame.endedRuns, frame.runs);
  frame.runs = frame.entryRuns;
  return 1;
}

/** `^` and `$` pin a position at an end of the input, so no run trades characters across one. */
function readAnchor(scan: Scan): number {
  if (!flush(scan)) return 0;
  const frame = topFrame(scan);
  frame.isComplex = true;
  frame.runs = [];
  return 1;
}

/** A quantifier of the pending atom (refused without one), else a plain character (a whole code point with `u`). */
function readPlain(scan: Scan, index: number): number {
  const quantifier = readQuantifier(scan.pattern, index);
  if (quantifier === undefined) {
    const codePoint = scan.isUnicode ? scan.pattern.codePointAt(index) : undefined;
    const source =
      codePoint === undefined ? scan.pattern.charAt(index) : String.fromCodePoint(codePoint);
    return readAtom(scan, source);
  }
  const frame = topFrame(scan);
  if (frame.pending === undefined) return 0;
  frame.hasQuantifier = true;
  frame.pending.quantifier = quantifier;
  frame.pending.isEndFixed = isEndFixed(scan, frame.pending.atom, index + quantifier.length);
  return quantifier.length;
}

function readToken(scan: Scan, index: number): number {
  switch (scan.pattern.charAt(index)) {
    case "\\":
      return readEscape(scan, index);
    case "[":
      return readClass(scan, index);
    case "(":
      return openGroup(scan, index);
    case ")":
      return closeGroup(scan, index);
    case "|":
      return readAlternative(scan);
    case "^":
    case "$":
      return readAnchor(scan);
    default:
      return readPlain(scan, index);
  }
}

/**
 * How the steps of a match can grow is a power of the input length: one for a run, one more for each pair of runs that
 * trade characters and each loose run that ends, one more when the match is tried at every position. More than a square is
 * refused, and the choices multiply that bound.
 */
function isAffordable(scan: Scan, whole: Frame): boolean {
  const isAnchored = scan.pattern.startsWith("^") && whole.alternatives === 1;
  const power = Number(scan.hasRun) + scan.trades + Number(!isAnchored);
  const choices = scan.choices * whole.alternatives;
  if (power === 0 && whole.length <= MAX_SHORT_LENGTH) return choices <= MAX_SHORT_CHOICES;
  return power <= 2 && choices <= (power < 2 ? MAX_CHOICES : MAX_SQUARE_CHOICES);
}

/**
 * Accepts a safe subset: no backreferences, no lookarounds, no `|` or quantifier inside a quantified group, no two
 * unbounded repetitions that can trade characters with nothing mandatory between them (`a*a*`, `\d+x?\d+`, `(a*)(a*)`),
 * at most one pair that can trade past a mandatory atom, or one run that can end in several places past one, in an
 * anchored pattern (`^\S+\.\S+$`), and a bound on the choices that multiply (`a?a?a?`). Conservative: some safe patterns
 * are refused, which only costs a weaker check.
 */
function isSafeSubset(pattern: string, isUnicode: boolean): boolean {
  const stack = [newFrame([])];
  const scan: Scan = { pattern, isUnicode, stack, choices: 1, hasRun: false, trades: 0 };
  let index = 0;
  while (index < pattern.length) {
    const length = readToken(scan, index);
    if (length === 0) return false;
    index += length;
  }
  if (scan.stack.length !== 1 || !flush(scan)) return false;
  return isAffordable(scan, topFrame(scan));
}

function compilePattern(pattern: string): RegExp | undefined {
  for (const flags of ["u", ""]) {
    try {
      return new RegExp(pattern, flags);
    } catch {
      // retry without the unicode flag
    }
  }
  return undefined;
}

/**
 * Compiles a pattern that passes the guard: with the `u` flag, and without it when the pattern is not valid in unicode
 * mode (a recorded email pattern has `\"` and `\-`). `undefined` when the pattern is refused or does not compile.
 * SECURITY: the builder owns this guard so every provider's patterns pass it before a value is matched against them.
 */
export function compileSafeRegex(pattern: string): RegExp | undefined {
  if (pattern.length === 0 || pattern.length > MAX_PATTERN_LENGTH) return undefined;
  const compiled = compilePattern(pattern);
  if (compiled === undefined || !isSafeSubset(pattern, compiled.unicode)) return undefined;
  return compiled;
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
