import { imageIdFromUrl } from "./deleteImages";

/**
 * Triggers a browser file download for a generated image URL.
 *
 * Uses a temporary anchor element with the `download` attribute rather than
 * navigating to the URL so the user stays on the current page and the browser
 * saves the file directly.
 */
export function downloadImage(url: string, filename?: string): void {
  const imageId = imageIdFromUrl(url);
  const extMatch = url.match(/\.(jpe?g|png|webp)(?:[?#]|$)/i);
  const ext = extMatch ? extMatch[1].toLowerCase() : "jpg";
  const resolvedName = filename ?? (imageId ? `generated-${imageId}.${ext}` : `generated-image.${ext}`);

  const link = document.createElement("a");
  link.href = url;
  link.download = resolvedName;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}
