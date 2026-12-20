// The wallet roster of core is `SESSION_TOKEN_WALLETS`. Every other list of wallets is keyed by it in the type system (the adapters, the
// entry readers) or checked here, so a wallet added to the roster fails until each place has it.
import { describe, expect, expectTypeOf, it } from "vitest";

import { findWalletRow } from "../../../api/methods/registry.js";
import sample from "../../../api/readers/session-tokens/session-tokens.fixtures.json" with { type: "json" };
import {
  SESSION_TOKEN_WALLETS,
  type SessionTokenWallet,
} from "../../../api/readers/session-tokens/session-token-entry.js";
import type { WalletType } from "../../../public/elements.js";
import { WALLET_ADAPTERS } from "./wallet-adapters.js";

describe("the wallet roster", () => {
  it("is the public wallet type", () => {
    expectTypeOf<WalletType>().toEqualTypeOf<SessionTokenWallet>();
  });

  it.each(SESSION_TOKEN_WALLETS)(
    "gives %s an adapter, a method row and a recorded E3 entry",
    (wallet) => {
      expect(WALLET_ADAPTERS[wallet].row.type).toBe(wallet);
      expect(findWalletRow("wallet", wallet)?.type).toBe(wallet);
      expect(sample.session_token.map(({ wallet_name: name }) => name)).toContain(wallet);
    },
  );

  it("has no adapter for a wallet outside it", () => {
    expect(Object.keys(WALLET_ADAPTERS).sort()).toEqual([...SESSION_TOKEN_WALLETS].sort());
  });
});
