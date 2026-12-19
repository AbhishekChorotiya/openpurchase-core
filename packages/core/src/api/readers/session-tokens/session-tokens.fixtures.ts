// Test data for the session token readers: the recorded sandbox response (placeholder values) and the helpers that build variants of it.
import sample from "./session-tokens.fixtures.json" with { type: "json" };
import type { ContractIssue } from "../../tolerant.js";
import { readSessionTokens } from "./read-session-tokens.js";

export { sample };

export function read(body: unknown) {
  const issues: ContractIssue[] = [];
  return { tokens: readSessionTokens(body, (issue) => issues.push(issue)), issues };
}

function recorded(walletName: string): Record<string, unknown> {
  const found = sample.session_token.find(({ wallet_name: name }) => name === walletName);
  if (found === undefined) throw new Error(`the sample has no ${walletName} entry`);
  return found;
}

export function objectAt(entry: Record<string, unknown>, key: string): object {
  const value = entry[key];
  if (typeof value !== "object" || value === null) throw new Error(`the sample has no ${key}`);
  return value;
}

export function firstOf(entry: Record<string, unknown>, key: string): object {
  const list = entry[key];
  const first: unknown = Array.isArray(list) ? list[0] : undefined;
  if (typeof first !== "object" || first === null) throw new Error(`the sample has no ${key}`);
  return first;
}

export const recordedGoogle = recorded("google_pay");
export const recordedApple = recorded("apple_pay");
export const recordedPaypal = recorded("paypal");
export const envelope = (...entries: unknown[]) => ({
  payment_id: "pay_1",
  session_token: entries,
});
export const withConnector = (entry: object, connector: string) => ({ ...entry, connector });
export const withNextAction = (entry: object, action: unknown) => ({
  ...entry,
  sdk_next_action: { next_action: action, should_block_confirm: null },
});
export const without = (entry: Record<string, unknown>, key: string): Record<string, unknown> =>
  Object.fromEntries(Object.entries(entry).filter(([name]) => name !== key));
