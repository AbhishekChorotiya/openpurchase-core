// Checks the payment element assets: catalog key parity and ICU argument parity, the bank labels and the method icons.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const readJson = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const en = readJson("../locales/en.payment.json");
const ar = readJson("../locales/ar.payment.json");
const banks = readJson("../banks.json");

// The card plus the nine P0 non-card payment method types of the payment element.
const METHODS = [
  "card",
  "ideal",
  "eps",
  "przelewy24",
  "klarna",
  "afterpay_clearpay",
  "paypal",
  "ali_pay",
  "knet",
  "benefit",
];
// Bank codes the backend lists for the bank-field methods (the recorded client payment-methods list).
const LISTED_BANKS = [
  "abn_amro,bunq,handelsbanken,ing,rabobank,sns_bank,triodos_bank,van_lanschot,moneyou,knab,regiobank,asn_bank,revolut",
  "austrian_anadi_bank_ag,brull_kallmus_bank_ag,marchfelder_bank,raiffeisen_bankengruppe_osterreich,hypo_bank_burgenland_aktiengesellschaft,volksbank_gruppe,hypo_tirol_bank_ag,hypo_oberosterreich_salzburg_steiermark,volkskreditbank_ag,hypo_alpeadriabank_international_ag,bankhaus_carl_spangler,dolomitenbank,bks_bank_ag,erste_bank_und_sparkassen,arzte_und_apotheker_bank,hypo_noe_lb_fur_niederosterreich_u_wien,hypo_vorarlberg_bank_ag,oberbank_ag,easybank_ag,bawag_psk_ag,capital_bank_grawe_gruppe_ag,schoellerbank_ag,sparda_bank_wien,bank_austria,bankhaus_schelhammer_und_schattera_ag,vr_bank_braunau,btv_vier_lander_bank",
  "banki_spbdzielcze,boz,credit_agricole,santander_przelew24,alior_bank,plus_bank,pbac_z_ipko,inteligo,citi,getin_bank,idea_bank,mbank_mtransfer,nest_przelew,toyota_bank,bank_nowy_bfg_sa,bnp_paribas,blik,bank_millennium,bank_pekao_sa,e_transfer_pocztowy24,noble_pay,volkswagen_bank",
  "n26,nationale_nederlanden,yoursafe",
].flatMap((list) => list.split(","));

const argumentsOf = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();

test("ar payment catalog has exactly the keys of en", () => {
  assert.deepEqual(Object.keys(ar).sort(), Object.keys(en).sort());
});

test("every key has the same ICU arguments in en and ar", () => {
  for (const [key, text] of Object.entries(en)) {
    assert.deepEqual(argumentsOf(ar[key]), argumentsOf(text), key);
  }
});

test("payment strings are non-empty text with only simple named arguments and no markup", () => {
  for (const catalog of [en, ar]) {
    for (const [key, text] of Object.entries(catalog)) {
      assert.equal(typeof text, "string", key);
      assert.ok(text.length > 0 && !/[<>]/.test(text.replaceAll(/\{\w+\}/g, "")), key);
      assert.equal(text.replaceAll(/\{\w+\}/g, "").match(/[{}]/), null, key);
    }
  }
});

test("catalogs name every supported method and the consent and mandate messages", () => {
  for (const method of METHODS) assert.ok(en[`payment.method.${method}`], method);
  for (const key of [
    "payment.consent.save.card",
    "payment.consent.save.method",
    "payment.consent.save.partial",
    "payment.mandate.card",
    "payment.mandate.method",
  ]) {
    assert.deepEqual(argumentsOf(en[key]).includes("merchant"), true, key);
  }
  assert.ok(en["payment.merchant.fallback"]);
});

test("catalogs carry the wallet sheet's labels, with no arguments", () => {
  for (const line of ["total", "subtotal", "shipping", "tax", "failed", "unknown"]) {
    const key = `payment.wallet.sheet.${line}`;
    for (const catalog of [en, ar]) assert.deepEqual(argumentsOf(catalog[key]), [], key);
  }
});

test("bank labels cover every listed bank code, with lower snake_case codes and non-empty names", () => {
  for (const code of LISTED_BANKS) assert.ok(banks[code], code);
  for (const [code, name] of Object.entries(banks)) {
    assert.match(code, /^[a-z0-9]+(_[a-z0-9]+)*$/, code);
    assert.ok(name.trim().length > 0, code);
  }
});

test("there is exactly one same-origin svg icon per method, with no scripts or external references", () => {
  const files = readdirSync(new URL("../icons/", import.meta.url)).sort();
  assert.deepEqual(files, METHODS.map((method) => `${method}.svg`).sort());
  for (const file of files) {
    const svg = readFileSync(new URL(`../icons/${file}`, import.meta.url), "utf8");
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/, file);
    assert.ok(!/<script|href=|url\(|on\w+=/i.test(svg), file);
    assert.ok(svg.length < 600, file);
  }
});
