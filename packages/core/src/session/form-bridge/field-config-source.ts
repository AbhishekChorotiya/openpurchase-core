// The v1 source of field config: the SDK config (E2) of the session's slot, read through the Superposition provider.
// It waits for E2 for a bounded time and gives no provider when E2 is missing, late or unreadable (doc 24 §5).
import type { SdkConfig } from "../../api/readers/sdk-config.js";
import { createSuperpositionFieldConfig } from "../../field-config/superposition/provider.js";
import type { FieldConfigProvider } from "../../forms/types.js";
import type { FieldConfigSource } from "./forms-engine.js";
import type { SdkConfigSlot } from "../state/sdk-config-slot.js";

/** How long a confirm waits for a late E2 before it goes on without extra fields (doc 24 §5). */
export const E2_WAIT_MS = 1500;
/**
 * How long `fetchFormSchema` and `validateForm` wait for E2: its own request timeout (10 s) plus a margin. The loader's
 * `FORM_TIMEOUT_MS` (15 s) must stay longer.
 */
export const SCHEMA_WAIT_MS = 11_000;

export interface E2FieldConfigDependencies {
  readonly slot: Pick<SdkConfigSlot, "whenSettled">;
  /**
   * Builds the provider for one E2 config object (a refreshed config is a new object, so a new provider).
   * Defaults to the Superposition provider; tests inject a fake.
   */
  readonly createFieldConfig?: (config: SdkConfig) => FieldConfigProvider;
}

export function createE2FieldConfig(dependencies: E2FieldConfigDependencies): FieldConfigSource {
  const { slot } = dependencies;
  const createFieldConfig = dependencies.createFieldConfig ?? createSuperpositionFieldConfig;
  const providers = new WeakMap<SdkConfig, FieldConfigProvider>();
  return async ({ forSchema }) => {
    const state = forSchema
      ? await slot.whenSettled(SCHEMA_WAIT_MS, { fresh: true })
      : await slot.whenSettled(E2_WAIT_MS);
    if (state.status !== "ready") return undefined;
    const existing = providers.get(state.config);
    if (existing !== undefined) return existing;
    const provider = createFieldConfig(state.config);
    providers.set(state.config, provider);
    return provider;
  };
}
