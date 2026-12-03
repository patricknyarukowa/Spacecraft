import { Injectable } from '@angular/core';
import { Camera, MediaTypeSelection, type MediaResult } from '@capacitor/camera';
import { Capacitor } from '@capacitor/core';

/**
 * The only place that talks to the camera plugin, so an iOS build (or a different plugin) changes this file alone.
 *
 * - No Android permissions are needed: the system camera app takes the photo through an intent, and the gallery
 *   uses the Android Photo Picker (ADR-077). Nothing is saved to the gallery.
 * - Files come back as `File` objects for the shared upload queue, which pre-checks them; the server re-encodes
 *   every image and strips its metadata (GPS included), whatever the device sends.
 * - Cancelling returns null / an empty list rather than an error.
 */
@Injectable({ providedIn: 'root' })
export class PhotoCapture {
  /** True inside the Android app; in a browser (ionic serve) the page falls back to a file input. */
  readonly native = Capacitor.isNativePlatform();

  async takePhoto(): Promise<File | null> {
    try {
      const result = await Camera.takePhoto({
        quality: 90,
        correctOrientation: true,
        saveToGallery: false,
        includeMetadata: false,
        editable: 'no',
      });
      return await toFile(result, 0);
    } catch (error) {
      if (isCancel(error)) return null;
      throw error;
    }
  }

  async chooseFromGallery(limit: number): Promise<File[]> {
    if (limit <= 0) return [];
    try {
      const { results } = await Camera.chooseFromGallery({
        mediaType: MediaTypeSelection.Photo,
        allowMultipleSelection: true,
        limit,
        includeMetadata: false,
        editable: 'no',
        correctOrientation: true,
        quality: 90,
      });
      const files = await Promise.all(results.slice(0, limit).map((result, i) => toFile(result, i)));
      return files.filter((f): f is File => f !== null);
    } catch (error) {
      if (isCancel(error)) return [];
      throw error;
    }
  }
}

/**
 * Reads the picked image through its WebView URL (`https://localhost/_capacitor_file_/...`, same origin, so the
 * CSP's connect-src 'self' covers it). Only those local URLs are fetched: never a remote one.
 */
async function toFile(result: MediaResult, index: number): Promise<File | null> {
  const path = result.webPath;
  if (!path || !isLocalWebPath(path)) return null;
  const response = await fetch(path);
  const blob = await response.blob();
  const extension = extensionFor(blob.type);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '');
  return new File([blob], `photo-${stamp}${index ? `-${index + 1}` : ''}.${extension}`, {
    type: blob.type || 'image/jpeg',
  });
}

export function isLocalWebPath(path: string): boolean {
  return /^(https?:\/\/localhost\/_capacitor_(file|content)_\/|blob:|capacitor:\/\/localhost\/)/.test(path);
}

export function extensionFor(type: string): string {
  switch (type.toLowerCase()) {
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
    case 'image/heic':
    case 'image/heif':
      return 'heic';
    default:
      return 'jpg';
  }
}

function isCancel(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /cancel/i.test(message);
}
