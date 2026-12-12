/**
 * Provider capability flags derived from environment variables. Used at startup
 * and by HTTP middleware to allow browse-only deploys without API keys.
 */
import { config, hasGemini, hasOpenai } from "./config.ts";

/** At least one image vendor key is configured. */
export const generationEnabled = hasOpenai || hasGemini;

/** No vendor keys: serve existing data and auth, block AI and persistence writes. */
export const readOnlyMode = !generationEnabled;

export function textGenerationAvailable(): boolean {
  return config.textProvider === "openai" ? hasOpenai : hasGemini;
}