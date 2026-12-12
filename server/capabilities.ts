/**
 * Provider capability flags derived from environment variables. Used at startup
 * and by HTTP middleware to gate generation behind login and API keys.
 */
import { config, hasGemini, hasOpenai } from "./config.ts";

/** At least one vendor API key is present on the server. */
export const providerKeysConfigured = hasOpenai || hasGemini;

/** Shared login password is configured (APP_PASSWORD). */
export const passwordProtectionEnabled = Boolean(config.appPassword);

/**
 * Authenticated users may generate and edit. Requires both provider keys and
 * APP_PASSWORD so anonymous visitors cannot spend someone else's API credits.
 */
export const clientGenerationEnabled = providerKeysConfigured && passwordProtectionEnabled;

/** Browse and auth only; blocks AI routes and persistence writes. */
export const readOnlyMode = !clientGenerationEnabled;

export function textGenerationAvailable(): boolean {
  return config.textProvider === "openai" ? hasOpenai : hasGemini;
}

/** Message for 503 responses when mutations are blocked in read-only mode. */
export function readOnlyBlockedMessage(): string {
  if (!providerKeysConfigured) {
    return "Generation and editing are unavailable until OPENAI_API_KEY and/or GEMINI_API_KEY is configured.";
  }
  if (!passwordProtectionEnabled) {
    return "Set APP_PASSWORD on the server to enable generation and protect your API keys.";
  }
  return "Generation and editing are temporarily unavailable.";
}