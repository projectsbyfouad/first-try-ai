import { MODELS, type ModelId } from "./models";

// The gallery page uses server records; this type also supports the local
// example gallery used by the Ideas page.
export type GalleryImage = {
  id: string;
  url: string;
  modelId: ModelId;
  prompt: string;
  generatedAt: Date;
};

const PROMPTS = [
  "A quiet harbor at dusk, fishing boats along a weathered pier, warm late light.",
  "Ceramic fox figurine on a sunlit windowsill, dust motes, shallow depth of field.",
  "Neon noodle stall in rain, steam off broth, wet asphalt reflections.",
  "Alpine cabin in fresh snow, chimney smoke, pale morning sky.",
  "Botanical still life with dried poppies and brass shears on linen.",
  "Portrait of a red-tailed hawk perched on driftwood, overcast coastal light.",
];

const PHOTO_IDS = [
  "1507525428034-b723cf961d3e",
  "1469474968028-56623f02e42e",
  "1470770841072-f978cf4d019e",
  "1500530855697-b586d89ba3ee",
  "1472214103451-9374bd1c798e",
  "1441974231531-c6227db76b6e",
  "1464822759023-fed622ff2c3b",
  "1501785888041-af3ee164176b",
  "1475924156734-496f6cae6c63",
  "1519681393784-d120267933ba",
  "1447752875215-b2761eb6e7d1",
  "1470071459604-3b5ec3a7fe05",
  "1500534314209-a25ddb2bd429",
  "1433086966358-54859d0ed716",
  "1418065460487-3e41a6c84dc5",
  "1426604966848-d7adac402bff",
];

// Ideas currently runs on local sample collections, so deterministic IDs and
// varied remote photos provide selectable examples without API persistence.
function seedImages(): GalleryImage[] {
  const models = MODELS.map((m) => m.id);
  const now = Date.now();
  return Array.from({ length: 72 }, (_, i) => {
    const photo = PHOTO_IDS[i % PHOTO_IDS.length];
    const h = 520 + ((i * 37) % 280);
    return {
      id: `g${i + 1}`,
      url: `https://images.unsplash.com/photo-${photo}?w=700&h=${h}&fit=crop&q=80`,
      modelId: models[i % models.length],
      prompt: PROMPTS[i % PROMPTS.length],
      generatedAt: new Date(now - i * 1000 * 60 * 47),
    };
  });
}

export const ALL_IMAGES = seedImages();

export function modelMeta(id: ModelId) {
  return MODELS.find((m) => m.id === id)!;
}

export function formatWhen(d: Date) {
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
