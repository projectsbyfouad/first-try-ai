import { fetch as undiciFetch } from "undici";
import { getImageModel } from "./models.ts";
import { outboundDispatcher } from "./tls.ts";
import { withThrottle, type Provider } from "./throttle.ts";

/**
 * All outbound OpenAI and Gemini requests go through Redis throttling
 * so a burst of image/text jobs cannot exceed the configured RPM.
 */
export function throttledFetch(provider: Provider, url: string, init?: RequestInit) {
  // Keep all external text and image traffic behind one throttle boundary;
  // callers should not invoke fetch directly for provider APIs. TLS uses TLS 1.3
  // with hybrid ML-KEM preference via the shared undici dispatcher.
  return withThrottle(provider, () =>
    undiciFetch(url, {
      ...init,
      dispatcher: outboundDispatcher(),
    })
  );
}

export function openaiImageBody(modelId: string, prompt: string, size: string) {
  // Validate provider ownership before building a request, which prevents a
  // Gemini model ID from silently reaching OpenAI's endpoint.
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
  // Translate the app-facing ID only after confirming this is a Gemini model.
  const model = getImageModel(modelId);
  if (!model || model.provider !== "gemini") {
    throw new Error(`Unknown Gemini image model: ${modelId}`);
  }
  return model.apiId;
}