import { config } from "./config.ts";
import { getImageModel } from "./models.ts";
import { throttledFetch } from "./providers.ts";
import { saveGeneratedImage } from "./storage.ts";

type SurveyAnswer = { question: string; answer: string };
type Orientation = "square" | "landscape" | "portrait";

function responseError(body: any, fallback: string) {
  return body?.error?.message ?? body?.message ?? fallback;
}

async function generateText(system: string, prompt: string, json = false) {
  if (config.textProvider === "openai") {
    const response = await throttledFetch("openai", "https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.openaiApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        messages: [
          { role: "system", content: system },
          { role: "user", content: prompt },
        ],
        ...(json ? { response_format: { type: "json_object" } } : {}),
        temperature: 0.7,
      }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(responseError(body, "Text generation failed"));
    return body.choices?.[0]?.message?.content?.trim() ?? "";
  }

  const response = await throttledFetch(
    "gemini",
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(config.geminiApiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.7,
          ...(json ? { responseMimeType: "application/json" } : {}),
        },
      }),
    }
  );
  const body = await response.json();
  if (!response.ok) throw new Error(responseError(body, "Text generation failed"));
  return body.candidates?.[0]?.content?.parts?.map((part: any) => part.text ?? "").join("").trim() ?? "";
}

export async function createSurveyQuestion(input: {
  idea: string;
  orientation: Orientation;
  answers: SurveyAnswer[];
  questionNumber: number;
  totalQuestions: number;
  revision?: string;
}) {
  const output = await generateText(
    "You are an art director helping someone specify an image. Ask one concise, useful question at a time. Questions must be tailored to the requested subject and must not change it. Give exactly three distinct short answer options. Return only JSON with keys question and options (an array of three strings).",
    JSON.stringify(input),
    true
  );
  const parsed = JSON.parse(output);
  if (
    typeof parsed.question !== "string" ||
    !Array.isArray(parsed.options) ||
    parsed.options.length !== 3 ||
    parsed.options.some((option: unknown) => typeof option !== "string")
  ) {
    throw new Error("The text model returned an invalid survey question");
  }
  return { question: parsed.question, options: parsed.options as [string, string, string] };
}

export async function optimizePrompt(input: {
  idea: string;
  orientation: Orientation;
  answers: SurveyAnswer[];
  revision?: string;
}) {
  const output = await generateText(
    "You are an expert image-prompt writer. Produce one polished, concrete image-generation prompt. Preserve the user's exact core subject and requested scene; never substitute another subject or setting. Incorporate their survey answers and revision, add useful composition, lighting, style, and material details only where consistent, and do not mention the instructions. Return only JSON with a single string key named prompt.",
    JSON.stringify(input),
    true
  );
  const parsed = JSON.parse(output);
  if (typeof parsed.prompt !== "string" || !parsed.prompt.trim()) {
    throw new Error("The text model returned an invalid image prompt");
  }
  return parsed.prompt.trim();
}

function imageSize(orientation: Orientation) {
  if (orientation === "landscape") return "1536x1024";
  if (orientation === "portrait") return "1024x1536";
  return "1024x1024";
}

export async function generateImage(input: {
  modelId: string;
  prompt: string;
  orientation: Orientation;
  source: string;
  sourceId?: string;
}) {
  const model = getImageModel(input.modelId);
  if (!model) throw new Error(`Unknown image model: ${input.modelId}`);

  if (model.provider === "openai") {
    if (!config.openaiApiKey) throw new Error("OPENAI_API_KEY is not configured");
    const response = await throttledFetch("openai", "https://api.openai.com/v1/images/generations", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.openaiApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: model.apiId,
        prompt: input.prompt,
        size: imageSize(input.orientation),
        quality: model.quality ?? "medium",
        n: 1,
      }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(responseError(body, "Image generation failed"));
    const image = body.data?.[0];
    if (!image?.b64_json) throw new Error("The image provider returned no image data");
    const saved = await saveGeneratedImage({
      buffer: Buffer.from(image.b64_json, "base64"),
      mimeType: "image/png",
      vendor: model.vendor,
      model: model.id,
      prompt: input.prompt,
      source: input.source,
      sourceId: input.sourceId,
    });
    return { ...saved, modelId: model.id };
  }

  if (!config.geminiApiKey) throw new Error("GEMINI_API_KEY is not configured");
  const response = await throttledFetch(
    "gemini",
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model.apiId)}:generateContent?key=${encodeURIComponent(config.geminiApiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: input.prompt }] }],
        generationConfig: {
          responseModalities: ["IMAGE"],
          imageConfig: { aspectRatio: input.orientation === "landscape" ? "16:9" : input.orientation === "portrait" ? "9:16" : "1:1" },
        },
      }),
    }
  );
  const body = await response.json();
  if (!response.ok) throw new Error(responseError(body, "Image generation failed"));
  const image = body.candidates?.[0]?.content?.parts?.find((part: any) => part.inlineData);
  if (!image?.inlineData?.data) throw new Error("The image provider returned no image data");
  const saved = await saveGeneratedImage({
    buffer: Buffer.from(image.inlineData.data, "base64"),
    mimeType: image.inlineData.mimeType ?? "image/png",
    vendor: model.vendor,
    model: model.id,
    prompt: input.prompt,
    source: input.source,
    sourceId: input.sourceId,
  });
  return { ...saved, modelId: model.id };
}
