import { ruleTester } from "../rule-tester.fixtures.js";
import { typeNaming } from "./type-naming.js";

const prefix = [{ messageId: "prefix" }];

ruleTester.run("type-naming", typeNaming, {
  valid: [
    { code: "interface Iban { value: string } type Token = string;" },
    { code: "interface InitOptions { locale: string }" },
    // Type parameters are free.
    { code: "type Reply<TReply> = Promise<TReply>;" },
    { code: "function wrap<TValue, T>(value: TValue, other: T) {}" },
    { code: "interface Store<TState> { state: TState }" },
  ],
  invalid: [
    { code: "interface IStore { state: string }", errors: prefix },
    { code: "type TReply = string;", errors: prefix },
    { code: "export type TOptions<T> = T[];", errors: prefix },
  ],
});
