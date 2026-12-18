/**
 * API catalog — keep IDs and public metadata in sync with src/catalog/models.ts.
 * Provider-specific request IDs live here so the server can validate a UI model
 * selection before making an external call.
 */
export const IMAGE_MODELS = [
  {
    id: "gpt-image-2.6-flare",
    vendor: "OpenAI",
    name: "GPT Image 2.6 Flare",
    apiId: "gpt-image-2.6-flare",
    quality: "medium" as const,
    provider: "openai" as const,
  },
  {
    id: "gpt-image-2.6-sunburst",
    vendor: "OpenAI",
    name: "GPT Image 2.6 Sunburst",
    apiId: "gpt-image-2.6-sunburst",
    quality: "medium" as const,
    provider: "openai" as const,
  },
  {
    id: "nano-banana-2.1",
    vendor: "Google",
    name: "Nano Banana 2.1",
    apiId: "gemini-nano-banana-2.1",
    quality: null,
    provider: "gemini" as const,
  },
  {
    id: "nano-banana-2-lite",
    vendor: "Google",
    name: "Nano Banana 2 Lite",
    apiId: "gemini-3.1-flash-lite-image",
    quality: null,
    provider: "gemini" as const,
  },
  {
    id: "nano-banana-3",
    vendor: "Google",
    name: "Nano Banana 3",
    apiId: "gemini-nano-banana-3",
    quality: null,
    provider: "gemini" as const,
  },
] as const;

export function getImageModel(id: string) {
  // Return undefined for unknown IDs so API handlers can reject unsupported
  // values instead of accidentally sending them to a provider.
  return IMAGE_MODELS.find((m) => m.id === id);
}
