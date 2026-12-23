import { ruleTester } from "../rule-tester.fixtures.js";
import { functionNaming } from "./function-naming.js";

const handler = [{ messageId: "handler" }];
const getter = [{ messageId: "getter" }];
const suffix = [{ messageId: "suffix" }];

ruleTester.run("function-naming", functionNaming, {
  valid: [
    // A spy stands in for a callback prop, and a value that is no function is no handler.
    { code: "const onReady = vi.fn();" },
    { code: 'const onScreen = state === "open";' },
    { code: 'const onGoogle = spawnSync("node", []);' },
    { code: "const onClose = useCallback(() => close(), []);" },
    // Callback props and handler parameters are where `on*` belongs.
    { code: "function mount(onClose: () => void) { onClose(); }" },
    { code: "export const props = { onReady: () => 1, onError() {} };" },
    { code: "interface Props { onReady: () => void; onChange(value: string): void }" },
    { code: "class Wallet { onClick() {} }" },
    { code: "const handleClick = () => 1; function online() {} const once = () => 1;" },
    // A synchronous `get*`, and a network call by its own name.
    { code: "function getTotal() { return 1; }" },
    { code: "const getTotal = (): number => 1;" },
    { code: "interface Store { getState(): State; getName: () => string }" },
    { code: "const getSchema = vi.fn().mockResolvedValue(schema);" },
    { code: "async function fetchSchema() {} function getaway(): Promise<void> { return run(); }" },
    { code: "function use(getTotal: () => number, onDone: () => Promise<void>) {}" },
    // `Async` in somebody else's name, or not at the end.
    { code: "await vi.advanceTimersByTimeAsync(1);" },
    { code: "const isAsyncReady = () => true;" },
  ],
  invalid: [
    { code: "const onClick = () => 1;", errors: handler },
    { code: "const onClick = function () {};", errors: handler },
    { code: "function onClick() {}", errors: handler },
    { code: "export async function onClick() {}", errors: handler },
    { code: "async function getSchema() {}", errors: getter },
    { code: "function getSchema(): Promise<Schema> { return load(); }", errors: getter },
    { code: "declare function getSchema(): Promise<Schema>;", errors: getter },
    { code: "const getSchema = async () => 1;", errors: getter },
    { code: "const getSchema = (): PromiseLike<Schema> => load();", errors: getter },
    { code: "class Forms { async getSchema() {} }", errors: getter },
    { code: "class Forms { async #getSchema() {} }", errors: getter },
    { code: "class Forms { getSchema = async () => 1; }", errors: getter },
    { code: "class Forms { getSchema: () => Promise<Schema>; }", errors: getter },
    { code: "abstract class Forms { abstract getSchema(): Promise<Schema>; }", errors: getter },
    { code: "export const forms = { async getSchema() {} };", errors: getter },
    { code: "export const forms = { getSchema: async () => 1 };", errors: getter },
    { code: "interface Forms { getSchema(type: string): Promise<Schema> }", errors: getter },
    { code: "interface Forms { getSchema: () => Promise<Schema> }", errors: getter },
    { code: "interface Forms { getSecret(): string | Promise<string> }", errors: getter },
    { code: "interface Forms { getSchema?: (() => Promise<Schema>) | undefined }", errors: getter },
    { code: "abstract class Forms { abstract getSchema: () => Promise<Schema>; }", errors: getter },
    { code: "function use(getToken: () => Promise<string>) {}", errors: getter },
    { code: "declare const getToken: () => Promise<string>;", errors: getter },
    { code: "const getToken: () => Promise<string> = async () => token;", errors: getter },
    { code: "const getToken = (async () => token) satisfies Load;", errors: getter },
    { code: "const onClick = (() => 1) satisfies () => number;", errors: handler },
    { code: "async function loadAsync() {}", errors: suffix },
    { code: "const saveAsync = () => 1;", errors: suffix },
    { code: "class Forms { saveAsync() {} }", errors: suffix },
    { code: "interface Forms { saveAsync(): void }", errors: suffix },
    { code: "const onClickAsync = () => 1;", errors: [...handler, ...suffix] },
  ],
});
