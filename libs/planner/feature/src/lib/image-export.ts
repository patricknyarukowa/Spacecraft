import { InjectionToken } from '@angular/core';

/** What happened to an exported image: downloaded or saved on the device, handed to the share sheet, or neither. */
export type ImageSaveResult = 'saved' | 'shared' | 'cancelled';

/**
 * Saves an exported image. The web app downloads it; the Android app provides one that writes it to the app's cache
 * and opens the share sheet (Capacitor Filesystem and Share), so the user picks where it goes.
 */
export interface ImageSaver {
  save(image: Blob, fileName: string): Promise<ImageSaveResult>;
}

/** Browser download through a temporary object URL (revoked straight after). */
export const downloadImage: ImageSaver = {
  async save(image, fileName) {
    const url = URL.createObjectURL(image);
    try {
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      link.rel = 'noopener';
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      link.remove();
      return 'saved';
    } finally {
      // Let the click's navigation start before the URL goes away.
      setTimeout(() => URL.revokeObjectURL(url), 0);
    }
  },
};

export const IMAGE_SAVER = new InjectionToken<ImageSaver>('IMAGE_SAVER', {
  providedIn: 'root',
  factory: () => downloadImage,
});

/**
 * A safe file name for an export: lower-case words from the given parts joined with hyphens, letters and digits
 * only (any script), at most 80 characters, with the extension. Never empty.
 */
export function exportFileName(parts: readonly (string | null | undefined)[], extension = 'png'): string {
  const words = parts
    .filter((p): p is string => !!p)
    .join(' ')
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  let name = '';
  for (const word of words) {
    const next = name ? `${name}-${word}` : word;
    if (next.length > 80) break;
    name = next;
  }
  return `${name || 'spacecraft'}.${extension}`;
}

/** Thumbnails are uploaded at most this often while planning. */
export const THUMBNAIL_INTERVAL_MS = 30_000;

/**
 * Whether to render and upload a new thumbnail: there is a save the last thumbnail doesn't show, and the last
 * upload was long enough ago (or `leaving`: the user is closing the planner, so this is the last chance).
 */
export function shouldCaptureThumbnail(
  lastSavedAt: number | null,
  lastCapture: { readonly at: number; readonly savedAt: number | null } | null,
  now: number,
  leaving = false,
): boolean {
  if (lastSavedAt === null) return false;
  if (!lastCapture) return true;
  if (lastCapture.savedAt !== null && lastCapture.savedAt >= lastSavedAt) return false;
  return leaving || now - lastCapture.at >= THUMBNAIL_INTERVAL_MS;
}

/**
 * The properties a plan drawing uses. Each is also an SVG presentation attribute, which is how they are copied:
 * inline `style` attributes would be blocked by the CSP (no 'unsafe-inline' for style-src-attr, ADR-042).
 */
const SVG_STYLE_PROPERTIES = [
  'fill',
  'fill-opacity',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-dasharray',
  'stroke-linecap',
  'stroke-linejoin',
  'opacity',
  'visibility',
  'display',
  'font-family',
  'font-size',
  'font-weight',
  'text-anchor',
  'dominant-baseline',
  'vector-effect',
  'paint-order',
] as const;

/**
 * A standalone copy of an on-screen SVG: component styles and CSS variables are resolved into presentation
 * attributes (an SVG drawn as an image sees no page CSS), and its size is fixed to what is on screen.
 */
export function standaloneSvg(svg: SVGSVGElement, width: number, height: number): string {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  const sources = [svg, ...Array.from(svg.querySelectorAll('*'))];
  const targets = [clone, ...Array.from(clone.querySelectorAll('*'))];
  sources.forEach((source, i) => {
    const target = targets[i] as SVGElement | undefined;
    if (!target) return;
    const computed = getComputedStyle(source);
    for (const property of SVG_STYLE_PROPERTIES) {
      const value = computed.getPropertyValue(property);
      if (value !== '') target.setAttribute(property, value);
    }
    target.removeAttribute('class');
  });
  // No explicit xmlns: the serialiser writes the SVG namespace itself, and a second one makes the XML invalid.
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));
  return new XMLSerializer().serializeToString(clone);
}

/**
 * Draws an on-screen SVG into a PNG at `scale` times its size, on the given background colour. The SVG is read
 * synchronously, during the call (callers rely on this to change it for the export and restore it straight after).
 */
export async function rasteriseSvg(svg: SVGSVGElement, scale: number, background: string): Promise<Blob> {
  const rect = svg.getBoundingClientRect();
  const width = Math.max(1, Math.round(rect.width));
  const height = Math.max(1, Math.round(rect.height));
  const ratio = Math.min(scale, 4096 / Math.max(width, height));
  const url = URL.createObjectURL(new Blob([standaloneSvg(svg, width, height)], { type: 'image/svg+xml' }));
  try {
    const image = new Image();
    image.decoding = 'async';
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser cannot draw the plan into an image.');
    context.fillStyle = background;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('The plan could not be exported.'))),
        'image/png',
      ),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Joins images into one PNG, side by side (`row`) or one above the other (`column`), with a gap between. */
export async function joinImages(
  images: readonly Blob[],
  direction: 'row' | 'column',
  background: string,
  gap = 16,
): Promise<Blob> {
  const bitmaps = await Promise.all(images.map((image) => createImageBitmap(image)));
  try {
    const row = direction === 'row';
    const width = row
      ? bitmaps.reduce((sum, b) => sum + b.width, 0) + gap * (bitmaps.length - 1)
      : Math.max(...bitmaps.map((b) => b.width));
    const height = row
      ? Math.max(...bitmaps.map((b) => b.height))
      : bitmaps.reduce((sum, b) => sum + b.height, 0) + gap * (bitmaps.length - 1);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser cannot draw the images together.');
    context.fillStyle = background;
    context.fillRect(0, 0, width, height);
    let offset = 0;
    for (const bitmap of bitmaps) {
      context.drawImage(bitmap, row ? offset : 0, row ? 0 : offset);
      offset += (row ? bitmap.width : bitmap.height) + gap;
    }
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('The images could not be joined.'))),
        'image/png',
      ),
    );
  } finally {
    for (const bitmap of bitmaps) bitmap.close();
  }
}
