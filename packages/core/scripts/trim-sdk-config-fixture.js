#!/usr/bin/env node
// Trims a recorded E2 (Superposition SDK config) response to the card slice the form engine tests use.
// Usage: node packages/core/scripts/trim-sdk-config-fixture.js <input.json> [output.json]
// Input (required): a recorded `{ status, body }` capture; the web SDK repo keeps them in apps/playground/server/fixtures.
// Default output: src/field-config/superposition/sdk-config-card.fixtures.json
// Keeps: contexts whose payment method is absent or `Card` (type absent, Credit or Debit); `dynamic_fields.*` defaults for
// billing, shipping, email, customer, description and card; the overrides those contexts reference (keys trimmed to the
// kept defaults); the `country` and `mandate_type` dimensions; the `card` entry of `payment_methods`; `context_used`
// and `account_config`. Merchant, profile and organisation ids are replaced by fake values everywhere.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { format, resolveConfig } from "prettier";

if (process.argv[2] === undefined) {
  console.error("Usage: node trim-sdk-config-fixture.js <input.json> [output.json]");
  process.exit(1);
}
const input = resolve(process.argv[2]);
const output = resolve(
  process.argv[3] ??
    resolve(import.meta.dirname, "../src/field-config/superposition/sdk-config-card.fixtures.json"),
);

const recorded = JSON.parse(readFileSync(input, "utf8"));
const body = recorded.body ?? recorded;
const {
  raw_configs: raw,
  context_used: used,
  payment_methods: methods,
  account_config: accountConfig,
} = body;

const KEPT_BASES = ["billing.", "shipping.", "email.", "customer.", "description.", "card."];
const PREFIX = "dynamic_fields.";
const keepKey = (key) => {
  if (!key.startsWith(PREFIX)) return false;
  const rest = `${key.slice(PREFIX.length).split("._").slice(0, -1).join("._")}.`;
  return KEPT_BASES.some((base) => rest.startsWith(base));
};

const defaults = Object.fromEntries(
  Object.entries(raw.default_configs).filter(([key]) => keepKey(key)),
);

const isCardContext = ({ condition }) =>
  (condition.payment_method === undefined || condition.payment_method === "Card") &&
  (condition.payment_method_type === undefined ||
    condition.payment_method_type === "Credit" ||
    condition.payment_method_type === "Debit");

const overrides = {};
const contexts = [];
for (const context of raw.contexts.filter(isCardContext)) {
  const ids = [];
  for (const id of context.override_with_keys) {
    const kept = Object.fromEntries(
      Object.entries(raw.overrides[id] ?? {}).filter(([key]) => key in defaults),
    );
    if (Object.keys(kept).length === 0) continue;
    overrides[id] = kept;
    ids.push(id);
  }
  if (ids.length > 0) contexts.push({ ...context, override_with_keys: ids });
}

const trimmed = {
  account_config: accountConfig,
  context_used: used,
  payment_methods: methods.filter((entry) => entry.payment_method === "card"),
  raw_configs: {
    contexts,
    default_configs: defaults,
    dimensions: {
      country: raw.dimensions.country,
      mandate_type: raw.dimensions.mandate_type,
    },
    overrides,
  },
};

// Scrub identifiers: every occurrence of a recorded id becomes a fake one.
const fakes = {
  organization_id: "org_fakeOrganization01",
  processor_merchant_id: "merchant_fake_0001",
  provider_merchant_id: "merchant_fake_0001",
  profile_id: "pro_fakeProfile0001",
};
let text = JSON.stringify(trimmed);
for (const [field, fake] of Object.entries(fakes)) {
  const real = used[field];
  if (typeof real === "string" && real.length > 0)
    text = text.split(JSON.stringify(real)).join(JSON.stringify(fake));
}

const file = await format(text, { ...(await resolveConfig(output)), filepath: output });
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, file);
console.log(
  `wrote ${output}: ${contexts.length} contexts, ${Object.keys(overrides).length} overrides, ${Object.keys(defaults).length} defaults`,
);
