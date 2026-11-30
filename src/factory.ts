import { ValidationError } from "@chat-adapter/shared";
import { RizamoAdapter } from "./adapter.js";
import { ADAPTER_NAME } from "./thread-id.js";
import type { RizamoAdapterConfig } from "./types.js";

const env = (name: string): string | undefined => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[name] || undefined;

/**
 * Rizamo's adapter, with what is not passed read from the environment: `RIZAMO_API_KEY`, `RIZAMO_WEBHOOK_SECRET` and
 * `RIZAMO_BASE_URL`. `apiKey` and `webhookSecret` also take a function, called again on every request.
 */
export function createRizamoAdapter(config: RizamoAdapterConfig = {}): RizamoAdapter {
  const apiKey = config.apiKey ?? env("RIZAMO_API_KEY");
  if (!apiKey && !config.client) {
    throw new ValidationError(ADAPTER_NAME, "A Rizamo API key is required: pass apiKey or set RIZAMO_API_KEY. Make one in Rizamo, under Developers, with inbox:read and inbox:write.");
  }
  return new RizamoAdapter({
    ...config,
    apiKey,
    webhookSecret: config.webhookSecret ?? env("RIZAMO_WEBHOOK_SECRET"),
    baseUrl: config.baseUrl ?? env("RIZAMO_BASE_URL"),
  });
}
