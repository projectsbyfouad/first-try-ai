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

export const ALL_IMAGES: GalleryImage[] = [];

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
