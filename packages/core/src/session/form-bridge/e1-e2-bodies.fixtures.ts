// Plain response and request-body builders for the session tests: the E1 and E2 wire bodies and the confirm bodies. They
// import no engine, so a test of any session folder can use them (form-bridge is below engine and confirm).
// The recorded fixture is test data of the forms layer, not part of its public surface.
import * as z from "zod/mini";

import fixture from "../../field-config/superposition/sdk-config-card.fixtures.json" with { type: "json" };
import type { HttpRequest, HttpResponse } from "../../ports/http.js";

export const json = (status: number, body: unknown): HttpResponse => ({
  status,
  headers: {},
  body: JSON.stringify(body),
});

const NETWORKS = [
  "Visa",
  "Mastercard",
  "AmericanExpress",
  "Discover",
  "JCB",
  "DinersClub",
  "UnionPay",
  "Interac",
  "CartesBancaires",
];

interface E1Body {
  readonly payment_methods_enabled: readonly object[];
  readonly customer_payment_methods: readonly unknown[];
  readonly intent_data: object;
}

export function e1Body(intent: object = {}, saved: unknown[] = []): E1Body {
  return {
    payment_methods_enabled: ["credit", "debit"].map((type) => ({
      payment_method: "card",
      payment_method_type: type,
      card_networks: NETWORKS,
      customer_acceptance_support: "supported",
    })),
    customer_payment_methods: saved,
    intent_data: {
      payment_id: "pay_123",
      status: "requires_payment_method",
      amount: 1000,
      currency: "USD",
      ...intent,
    },
  };
}

/** The recorded E2 body limited to the given connectors (the eligibility rules only; `raw_configs` is untouched). */
export function e2Body(...connectors: string[]): unknown {
  const keep = new Set(connectors);
  return {
    ...fixture,
    payment_methods: fixture.payment_methods.map((method) => ({
      ...method,
      payment_method_types: method.payment_method_types.map((type) => ({
        ...type,
        criteria_rules: type.criteria_rules.map((rule) => ({
          ...rule,
          eligible_connectors: rule.eligible_connectors.filter((name) => keep.has(name)),
        })),
      })),
    })),
  };
}

const bodySchema = z.record(z.string(), z.unknown());

/** The E4 request bodies (everything that is not a GET). */
export function confirmBodies(requests: readonly HttpRequest[]): Record<string, unknown>[] {
  return requests
    .filter((request) => request.method !== "GET")
    .map((request) => bodySchema.parse(JSON.parse(String(request.body))));
}
