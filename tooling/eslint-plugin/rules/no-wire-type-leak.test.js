import { ruleTester } from "../rule-tester.fixtures.js";
import { noWireTypeLeak } from "./no-wire-type-leak.js";

const options = [
  {
    allowedFiles: ["src/api/{wire,readers,requests,methods}/**"],
    wireFiles: ["src/api/wire/**"],
  },
];
const outside = "/repo/src/session/confirm.ts";
const api = "/repo/src/api/call.ts";
const reader = "/repo/src/api/readers/payment.ts";
const module = [{ messageId: "module" }];
const named = (name) => [{ messageId: "name", data: { name } }];
const star = [{ messageId: "star" }];

ruleTester.run("no-wire-type-leak", noWireTypeLeak, {
  valid: [
    {
      code: 'export * from "./base.js"; export interface PaymentWire { id: string }',
      filename: "/repo/src/api/wire/payments.ts",
      options,
    },
    ...["readers/payment", "requests/confirm/build", "methods/registry"].map((path) => ({
      code: 'import { PaymentWire } from "../wire/payments.js"; export const read = (wire: PaymentWire) => wire;',
      filename: `/repo/src/api/${path}.ts`,
      options,
    })),
    {
      code: 'import * as base from "./base.js"; export * from "./saved.js";',
      filename: reader,
      options,
    },
    { code: 'import * as z from "zod/mini"; export * from "zod";', filename: outside, options },
    {
      code: 'import { readPayment } from "../api/readers/payment.js";',
      filename: outside,
      options,
    },
    { code: 'import { a } from "./wire.js";', filename: outside, options },
    { code: 'import { a } from "../wire/a.js";', filename: outside, options },
    { code: "export interface Payment { wire: string }", filename: outside, options },
    { code: 'export const WIRE_VERSION = "1";', filename: api, options },
  ],
  invalid: [
    { code: 'import "../api/wire/payments.js";', filename: outside, options, errors: module },
    { code: 'import "./wire/payments.js";', filename: api, options, errors: module },
    { code: 'import "./wire";', filename: api, options, errors: module },
    { code: 'export * from "./wire/payments.js";', filename: api, options, errors: module },
    { code: 'import("./wire/payments.js");', filename: api, options, errors: module },
    {
      code: 'import "@openpurchase/core/api/wire/payments";',
      filename: outside,
      options,
      errors: module,
    },
    {
      code: 'type A = import("./wire/payments.js").Payment;',
      filename: api,
      options,
      errors: module,
    },
    {
      code: 'type A = import("./readers/payment.js").PaymentWire;',
      filename: api,
      options,
      errors: named("PaymentWire"),
    },
    {
      code: 'import { PaymentWire } from "../api/readers/payment.js";',
      filename: outside,
      options,
      errors: named("PaymentWire"),
    },
    {
      code: 'import { type PaymentWire as Payment } from "./readers/payment.js";',
      filename: api,
      options,
      errors: named("PaymentWire"),
    },
    {
      code: 'export { PaymentWire as Payment } from "./readers/payment.js";',
      filename: api,
      options,
      errors: named("PaymentWire"),
    },
    {
      code: 'export type { Payment as PaymentWire } from "./readers/payment.js";',
      filename: api,
      options,
      errors: named("PaymentWire"),
    },
    {
      code: 'export * as PaymentWire from "./readers/payment.js";',
      filename: api,
      options,
      errors: [...star, ...named("PaymentWire")],
    },
    {
      code: "export interface PaymentWire { id: string }",
      filename: api,
      options,
      errors: named("PaymentWire"),
    },
    {
      code: "export type PaymentWire = string;",
      filename: outside,
      options,
      errors: named("PaymentWire"),
    },
    {
      code: "export const paymentWire = 1, otherWire = 2;",
      filename: outside,
      options,
      errors: [...named("paymentWire"), ...named("otherWire")],
    },
    // A star takes every name of the module, the wire types among them.
    { code: 'export * from "./readers/payment.js";', filename: api, options, errors: star },
    {
      code: 'export * as payments from "./readers/payment.js";',
      filename: api,
      options,
      errors: star,
    },
    {
      code: 'import * as readers from "../api/readers/payment.js"; export type A = readers.PaymentWire;',
      filename: outside,
      options,
      errors: star,
    },
    { code: 'export * from "@openpurchase/core/api";', filename: outside, options, errors: star },
    // The code that reads or writes the wire imports its types but exports none.
    {
      code: 'import { PaymentWire } from "../wire/payments.js"; export type { PaymentWire };',
      filename: reader,
      options,
      errors: named("PaymentWire"),
    },
    {
      code: 'export type { PaymentWire as Payment } from "../wire/payments.js";',
      filename: reader,
      options,
      errors: [...named("PaymentWire"), ...module],
    },
    { code: 'export * from "../wire/payments.js";', filename: reader, options, errors: module },
    {
      code: "export interface PaymentWire { id: string }",
      filename: reader,
      options,
      errors: named("PaymentWire"),
    },
  ],
});
