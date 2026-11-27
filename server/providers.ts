import { getImageModel } from "./models.ts";
import { withThrottle, type Provider } from "./throttle.ts";

/**
 * All outbound OpenAI and Gemini requests go through Redis throttling
 * so a burst of image/text jobs cannot exceed the configured RPM.
 */
export function throttledFetch(provider: Provider, url: string, init?: RequestInit) {
  return withThrottle(provider, () => fetch(url, init));
}

export function openaiImageBody(modelId: string, prompt: string, size: string) {
  const model = getImageModel(modelId);
  if (!model || model.provider !== "openai") {
    throw new Error(`Unknown OpenAI image model: ${modelId}`);
  }
  return {
    model: model.apiId,
    prompt,
    size,
    quality: model.quality ?? "medium",
    n: 1,
  };
}

export function geminiImageModel(modelId: string) {
  const model = getImageModel(modelId);
  if (!model || model.provider !== "gemini") {
    throw new Error(`Unknown Gemini image model: ${modelId}`);
  }
  return model.apiId;
}
