// Parse the opaque filename segment we use for gallery files so legacy chat
// messages that only store URLs can still be deleted after this feature ships.
export function imageIdFromUrl(url: string): string | null {
  const match = url.match(/\/images\/([0-9a-f-]{36})\./i);
  return match?.[1] ?? null;
}

export async function deleteGalleryImages(ids: string[]): Promise<string[]> {
  const response = await fetch("/api/images", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Could not delete images.");
  return Array.isArray(data.ids) ? data.ids : [];
}