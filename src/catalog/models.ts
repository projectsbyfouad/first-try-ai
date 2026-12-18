// Shared UI catalog. Keep IDs, providers, and API IDs aligned with
// server/models.ts; availability is filtered by the server at runtime.
export const MODELS = [
  {
    id: "gpt-image-2.6-flare",
    vendor: "OpenAI",
    name: "GPT Image 2.6 Flare",
    apiId: "gpt-image-2.6-flare",
    quality: "medium",
    provider: "openai",
  },
  {
    id: "gpt-image-2.6-sunburst",
    vendor: "OpenAI",
    name: "GPT Image 2.6 Sunburst",
    apiId: "gpt-image-2.6-sunburst",
    quality: "medium",
    provider: "openai",
  },
  {
    id: "nano-banana-2.1",
    vendor: "Google",
    name: "Nano Banana 2.1",
    apiId: "gemini-nano-banana-2.1",
    quality: null,
    provider: "gemini",
  },
  {
    id: "nano-banana-2-lite",
    vendor: "Google",
    name: "Nano Banana 2 Lite",
    apiId: "gemini-3.1-flash-lite-image",
    quality: null,
    provider: "gemini",
  },
  {
    id: "nano-banana-3",
    vendor: "Google",
    name: "Nano Banana 3",
    apiId: "gemini-nano-banana-3",
    quality: null,
    provider: "gemini",
  },
] as const;

export type ModelId = (typeof MODELS)[number]["id"];

export const DEFAULT_MODEL_IDS: ModelId[] = [
  "gpt-image-2.6-flare",
  "nano-banana-2-lite",
];
