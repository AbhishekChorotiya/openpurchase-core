// The form engine inside a real session engine over a fake HttpPort: exact E4 bodies, enforcement, saved card, lifecycle.
import { afterEach, describe, expect, it, vi } from "vitest";

import { SensitiveIntentPrefill } from "../../api/readers/intent-prefill.js";
import type { HttpResponse } from "../../ports/http.js";
import type { FormError } from "../../forms/form-contracts.js";
import { encodeBase64Utf8 } from "../../lib/base64.js";
import { markSensitive } from "../../lib/brand.js";
import { confirmBodies, e1Body, e2Body, json } from "../form-bridge/e1-e2-bodies.fixtures.js";
import { startEngine } from "./create-session-engine.fixtures.js";

const US_ADDRESS = {
  "billing.address.first_name": " Ada ",
  "billing.address.last_name": "Lovelace",
  "billing.address.line1": "1 Main St",
  "billing.address.city": "San Francisco",
  "billing.address.state": "CA",
  "billing.address.zip": "94105",
  "billing.address.country": "us",
  email: "ada@example.com",
};
const withoutEmail = Object.fromEntries(
  Object.entries(US_ADDRESS).filter(([id]) => id !== "email"),
);
const values = (extra: Record<string, string> = {}) => markSensitive({ ...US_ADDRESS, ...extra });

const CARD_BODY = {
  card_number: "4242424242424242",
  card_exp_month: "12",
  card_exp_year: "30",
  card_cvc: "123",
};
const ADDRESS_BODY = {
  city: "San Francisco",
  country: "US",
  first_name: "Ada",
  last_name: "Lovelace",
  line1: "1 Main St",
  state: "CA",
  zip: "94105",
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("confirm with required billing fields", () => {
  it("cybersource in the US: billing address and billing.email under payment_method_data, nothing else", async () => {
    const { engine, requests } = await startEngine({ e2: json(200, e2Body("cybersource")) });
    const result = await engine.confirm({ forms: { values: values() } });
    expect(result.status).toBe("succeeded");
    const [body] = confirmBodies(requests);
    expect(body?.["payment_method_data"]).toEqual({
      card: CARD_BODY,
      billing: { address: ADDRESS_BODY, email: "ada@example.com" },
    });
    // The owner's constraint: nothing at the top level except what existed before.
    expect(Object.keys(body ?? {}).sort()).toEqual([
      "browser_info",
      "client_secret",
      "payment_method",
      "payment_method_data",
    ]);
    engine.destroy();
  });

  it("bankofamerica in the US: the email goes to the root `email`, not billing", async () => {
    const { engine, requests } = await startEngine({ e2: json(200, e2Body("bankofamerica")) });
    await engine.confirm({ forms: { values: values() } });
    const [body] = confirmBodies(requests);
    expect(body?.["email"]).toBe("ada@example.com");
    expect(body?.["payment_method_data"]).toEqual({
      card: CARD_BODY,
      billing: { address: ADDRESS_BODY },
    });
    expect(Object.keys(body ?? {}).sort()).toEqual([
      "browser_info",
      "client_secret",
      "email",
      "payment_method",
      "payment_method_data",
    ]);
    engine.destroy();
  });

  it("never overwrites an email the intent already carries (root email target dropped)", async () => {
    const { engine, requests } = await startEngine({
      e1: () => json(200, e1Body({ email: "intent@example.com" })),
      e2: json(200, e2Body("bankofamerica")),
    });
    const result = await engine.confirm({ forms: { values: markSensitive(withoutEmail) } });
    expect(result.status).toBe("succeeded");
    const [body] = confirmBodies(requests);
    expect(body).not.toHaveProperty("email");
    expect(body?.["payment_method_data"]).toEqual({
      card: CARD_BODY,
      billing: { address: ADDRESS_BODY },
    });
    engine.destroy();
  });

  it("hides billing.email and sends the customer's prefilled value", async () => {
    const { engine, requests } = await startEngine({
      e1: () => json(200, e1Body({ email: "intent@example.com" })),
      e2: json(200, e2Body("cybersource")),
    });
    const result = await engine.confirm({ forms: { values: markSensitive(withoutEmail) } });
    expect(result.status).toBe("succeeded");
    const [body] = confirmBodies(requests);
    expect(body?.["payment_method_data"]).toMatchObject({
      billing: { email: "intent@example.com" },
    });
    expect(body).not.toHaveProperty("email");
    engine.destroy();
  });

  it("uses the intent's billing country to pick the DE rules (no state field)", async () => {
    const { engine, requests } = await startEngine({
      e1: () => json(200, e1Body({ billing: { address: { country: "de" } } })),
      e2: json(200, e2Body("cybersource")),
    });
    const typed = markSensitive({
      ...US_ADDRESS,
      "billing.address.country": "DE",
      "billing.address.state": "",
      "billing.address.zip": "10115",
    });
    const result = await engine.confirm({ forms: { values: typed } });
    expect(result.status).toBe("succeeded");
    const [body] = confirmBodies(requests);
    expect(JSON.stringify(body?.["payment_method_data"])).not.toContain('"state"');
    engine.destroy();
  });

  it("sends the same body as before when E2 is unavailable, even with enforcement on", async () => {
    const { engine, requests } = await startEngine({
      e2: json(500, { error: { code: "HE_00" } }),
    });
    const result = await engine.confirm({ forms: { values: values() } });
    expect(result.status).toBe("succeeded");
    const [body] = confirmBodies(requests);
    expect(body?.["payment_method_data"]).toEqual({ card: CARD_BODY });
    engine.destroy();
  });
});

describe("enforcement", () => {
  it("a new card with a missing required field is refused", async () => {
    const { engine, requests } = await startEngine({
      e2: json(200, e2Body("cybersource")),
    });
    const result = await engine.confirm();
    expect(result.error).toMatchObject({ code: "field_required" });
    expect(confirmBodies(requests)).toHaveLength(0);
    engine.destroy();
  });

  it("on: requires_payment_method naming the first missing field, no card read, no E4", async () => {
    const collected = { count: 0 };
    const { engine, requests } = await startEngine({
      e2: json(200, e2Body("cybersource")),
      collected,
    });
    const result = await engine.confirm({
      forms: { values: markSensitive({ "billing.address.first_name": "Ada" }) },
    });
    expect(result.status).toBe("requires_payment_method");
    expect(result.error).toMatchObject({
      type: "validation_error",
      code: "field_required",
      field: "billing.address.last_name",
      // A form field gets the generic text, never the card name text (doc 14 section 4).
      message: "This field is required.",
    });
    expect(confirmBodies(requests)).toHaveLength(0);
    expect(collected.count).toBe(0);
    // The session is usable again.
    expect(engine.snapshot.getState().state).toBe("ready");
    engine.destroy();
  });

  it("a form field error carries the form messages' text", async () => {
    const { engine } = await startEngine({
      e2: json(200, e2Body("cybersource")),
      formMessages: (code) => `form:${code}`,
    });
    const result = await engine.confirm({
      forms: { values: markSensitive({ "billing.address.first_name": "Ada" }) },
    });
    expect(result.error).toMatchObject({
      code: "field_required",
      field: "billing.address.last_name",
      message: "form:field_required",
    });
    engine.destroy();
  });

  it("on: an invalid value is field_invalid with the field id", async () => {
    const { engine, requests } = await startEngine({
      e2: json(200, e2Body("cybersource")),
    });
    const result = await engine.confirm({ forms: { values: values({ email: "not-an-email" }) } });
    expect(result.error).toMatchObject({ code: "field_invalid", field: "email" });
    expect(confirmBodies(requests)).toHaveLength(0);
    engine.destroy();
  });

  it("on: a prefilled member of a visible group counts as filled (defaults reach validation)", async () => {
    const { engine, requests } = await startEngine({
      e1: () => json(200, e1Body({ billing: { address: { first_name: "Grace" } } })),
      e2: json(200, e2Body("cybersource")),
    });
    const rest = Object.fromEntries(
      Object.entries(US_ADDRESS).filter(([id]) => id !== "billing.address.first_name"),
    );
    const result = await engine.confirm({ forms: { values: markSensitive(rest) } });
    expect(result.status).toBe("succeeded");
    const [body] = confirmBodies(requests);
    expect(body?.["payment_method_data"]).toMatchObject({
      billing: { address: { first_name: "Grace", last_name: "Lovelace" } },
    });
    engine.destroy();
  });

  it("on: a prefilled shown field the customer cleared is neither refilled nor accepted as filled", async () => {
    const { engine, requests } = await startEngine({
      e1: () => json(200, e1Body({ billing: { address: { first_name: "Grace" } } })),
      e2: json(200, e2Body("cybersource")),
    });
    const blank = values({ "billing.address.first_name": "" });
    const refused = await engine.confirm({
      forms: { values: blank, cleared: ["billing.address.first_name"] },
    });
    expect(refused.error).toMatchObject({
      code: "field_required",
      field: "billing.address.first_name",
    });
    expect(confirmBodies(requests)).toHaveLength(0);
    // Without the marker the blank value falls back to the prefill, as headless callers rely on.
    const refilled = await engine.confirm({ forms: { values: blank } });
    expect(refilled.status).toBe("succeeded");
    expect(confirmBodies(requests)[0]?.["payment_method_data"]).toMatchObject({
      billing: { address: { first_name: "Grace" } },
    });
    engine.destroy();
  });

  it("on: complete values go through", async () => {
    const { engine } = await startEngine({
      e2: json(200, e2Body("cybersource")),
    });
    await expect(engine.confirm({ forms: { values: values() } })).resolves.toMatchObject({
      status: "succeeded",
    });
    engine.destroy();
  });
});

describe("onRefused", () => {
  const saved = {
    payment_token: "token_1",
    payment_method: "card",
    payment_method_type: "credit",
    default_payment_method_set: false,
    requires_cvv: false,
    payment_method_data: {
      card: { last4_digits: "4242", expiry_month: "12", expiry_year: "2030", card_network: "Visa" },
    },
  };
  const typedSentinel = "typedSentinel_TYPED_91c2";

  it("is called once with every error in schema order, before the result, with no value", async () => {
    const calls: (readonly FormError[])[] = [];
    const collected = { count: 0 };
    const { engine, requests } = await startEngine({
      e2: json(200, e2Body("cybersource")),
      collected,
    });
    const result = await engine.confirm({
      forms: {
        values: markSensitive({
          "billing.address.first_name": typedSentinel,
          email: typedSentinel,
        }),
        onRefused: (errors) => {
          calls.push(errors);
        },
      },
    });
    expect(calls).toHaveLength(1);
    const [errors] = calls;
    expect(errors?.[0]).toEqual({
      field: "billing.address.last_name",
      code: "field_required",
      rule: "required",
    });
    expect(errors?.map((error) => error.field)).toEqual([
      "billing.address.last_name",
      "email",
      "billing.address.line1",
      "billing.address.city",
      "billing.address.state",
      "billing.address.country",
      "billing.address.zip",
    ]);
    expect(result.error).toMatchObject({ field: errors?.[0]?.field });
    expect(JSON.stringify(calls)).not.toContain(typedSentinel);
    // The refusal costs no card read and no request.
    expect(collected.count).toBe(0);
    expect(confirmBodies(requests)).toHaveLength(0);
    engine.destroy();
  });

  it("is not called for a success", async () => {
    const onRefused = vi.fn();
    const { engine } = await startEngine({ e2: json(200, e2Body("cybersource")) });
    await engine.confirm({ forms: { values: values(), onRefused } });
    expect(onRefused).not.toHaveBeenCalled();
    engine.destroy();
  });

  it("is not called for a saved card, which is never refused", async () => {
    const onRefused = vi.fn();
    const { engine } = await startEngine({
      e1: () => json(200, e1Body({}, [saved])),
      e2: json(200, e2Body("cybersource")),
    });
    const result = await engine.confirm({
      paymentMethod: { savedPaymentMethodId: "token_1" },
      forms: { onRefused },
    });
    expect(result.status).toBe("succeeded");
    expect(onRefused).not.toHaveBeenCalled();
    engine.destroy();
  });
});

describe("saved card", () => {
  const saved = {
    payment_token: "token_1",
    payment_method: "card",
    payment_method_type: "credit",
    default_payment_method_set: false,
    requires_cvv: false,
    payment_method_data: {
      card: { last4_digits: "4242", expiry_month: "12", expiry_year: "2030", card_network: "Visa" },
    },
  };

  it("collects and writes the required billing fields too (C9)", async () => {
    const { engine, requests } = await startEngine({
      e1: () => json(200, e1Body({}, [saved])),
      e2: json(200, e2Body("cybersource")),
    });
    const result = await engine.confirm({
      paymentMethod: { savedPaymentMethodId: "token_1" },
      forms: { values: values() },
    });
    expect(result.status).toBe("succeeded");
    const [body] = confirmBodies(requests);
    expect(body?.["payment_token"]).toBe("token_1");
    expect(body?.["payment_method_data"]).toEqual({
      billing: { address: ADDRESS_BODY, email: "ada@example.com" },
    });
    engine.destroy();
  });

  it("never refuses a saved card for a missing field; logs the unmet count with saved:true", async () => {
    const logs: { name: string; attributes: unknown }[] = [];
    const { engine, requests } = await startEngine({
      e1: () => json(200, e1Body({}, [saved])),
      e2: json(200, e2Body("cybersource")),
      logs,
    });
    const result = await engine.confirm({ paymentMethod: { savedPaymentMethodId: "token_1" } });
    expect(result.status).toBe("succeeded");
    expect(confirmBodies(requests)).toHaveLength(1);
    const unmet = logs.find((log) => log.name === "forms.required_unmet");
    expect(unmet?.attributes).toMatchObject({ enforced: false, saved: true });
    expect(unmet?.attributes).not.toHaveProperty("count", 0);
    engine.destroy();
  });
});

describe("E2 and prefill lifecycle", () => {
  it("waits for a late E2 up to the cap, then confirms without extra fields", async () => {
    const { engine, requests } = await startEngine({
      e2: new Promise<HttpResponse>(() => undefined),
    });
    // The harness clock fires the 1.5 s wait at once, so a pending E2 means an empty form.
    const result = await engine.confirm({ forms: { values: values() } });
    expect(result.status).toBe("succeeded");
    expect(confirmBodies(requests)).toHaveLength(1);
    engine.destroy();
  });

  it("clears the intent prefill on destroy, on completion and when a refresh replaces it", async () => {
    const clear = vi.spyOn(SensitiveIntentPrefill.prototype, "clear");
    const { engine } = await startEngine({ e2: json(200, e2Body("cybersource")) });
    await engine.refresh();
    expect(clear).toHaveBeenCalledTimes(1);
    engine.destroy();
    expect(clear).toHaveBeenCalledTimes(2);

    clear.mockClear();
    const done = await startEngine({
      e1: () => json(200, e1Body()),
      e2: json(200, e2Body("cybersource")),
    });
    await done.engine.confirm({ forms: { values: values() } });
    // The payment completed, so the customer details are dropped.
    expect(clear).toHaveBeenCalled();
    done.engine.destroy();
  });

  it("fetches E2 again on refresh and uses the replaced prefill", async () => {
    let call = 0;
    const { engine, requests, e2Requests } = await startEngine({
      e1: () => {
        call += 1;
        return json(200, e1Body(call === 1 ? {} : { email: "second@example.com" }));
      },
      e2: json(200, e2Body("cybersource")),
    });
    expect(e2Requests).toHaveLength(1);
    await engine.refresh();
    await Promise.resolve();
    expect(e2Requests).toHaveLength(2);
    await engine.confirm({ forms: { values: markSensitive(withoutEmail) } });
    const [body] = confirmBodies(requests);
    expect(body?.["payment_method_data"]).toMatchObject({
      billing: { email: "second@example.com" },
    });
    engine.destroy();
  });

  it("makes no E2 request on refresh for a token without a payment id", async () => {
    const { engine, e2Requests } = await startEngine({
      credential: {
        sdkAuthorization: encodeBase64Utf8(
          "client_secret=pay_77_secret_aaa,profile_id=pr_1,publishable_key=pk_snd_123",
        ),
      },
    });
    await engine.refresh();
    expect(e2Requests).toHaveLength(0);
    engine.destroy();
  });
});

describe("confirm with a registry method", () => {
  const listed = (): ReturnType<typeof json> => {
    const body = e1Body({ return_url: "https://merchant.test/return" });
    return json(200, {
      ...body,
      payment_methods_enabled: [
        ...body.payment_methods_enabled,
        {
          payment_method: "bank_redirect",
          payment_method_type: "ideal",
          bank_names: ["ing"],
          customer_acceptance_support: "unsupported",
        },
      ],
    });
  };
  const ideal = { paymentMethod: { category: "bank_redirect", type: "ideal" } };

  it("sends the method's body and reads no card field", async () => {
    const collected = { count: 0 };
    const { engine, requests } = await startEngine({ e1: listed, collected });
    const result = await engine.confirm(ideal);
    expect(result.status).toBe("succeeded");
    const [body] = confirmBodies(requests);
    expect(body).toMatchObject({
      payment_method: "bank_redirect",
      payment_method_data: { bank_redirect: { ideal: {} } },
    });
    expect(JSON.stringify(body)).not.toContain("card_number");
    expect(collected.count).toBe(0);
    engine.destroy();
  });

  it("makes no request for a method a refresh removed after it was chosen", async () => {
    let isListed = true;
    const { engine, requests } = await startEngine({
      e1: () =>
        isListed ? listed() : json(200, e1Body({ return_url: "https://merchant.test/r" })),
    });
    isListed = false;
    await engine.refresh();
    const before = requests.length;
    const result = await engine.confirm(ideal);
    expect(result).toMatchObject({
      status: "requires_payment_method",
      error: { code: "payment_method_unavailable", isRetryable: true },
    });
    expect(requests).toHaveLength(before);
    engine.destroy();
  });

  it("throws return_url_required before any request when neither side gives a url", async () => {
    const body = e1Body();
    const { engine, requests } = await startEngine({
      e1: () =>
        json(200, {
          ...body,
          payment_methods_enabled: [
            {
              payment_method: "bank_redirect",
              payment_method_type: "ideal",
              customer_acceptance_support: "unsupported",
            },
          ],
        }),
    });
    const before = requests.length;
    await expect(engine.confirm(ideal)).rejects.toMatchObject({ code: "return_url_required" });
    expect(requests).toHaveLength(before);
    expect(engine.snapshot.getState().state).toBe("ready");
    engine.destroy();
  });
});
