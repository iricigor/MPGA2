export function apiOrigin(value?: string): string {
  if (!value) return "";
  const url = new URL(value);
  if (url.protocol !== "https:" || url.origin !== value || !url.hostname.endsWith(".azurewebsites.net")) {
    throw new Error("Expected an HTTPS Function App origin without a path.");
  }
  return value;
}

export const galleryOrigin = apiOrigin(import.meta.env?.VITE_GALLERY_API_ORIGIN);
