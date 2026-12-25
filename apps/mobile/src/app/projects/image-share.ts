import { Capacitor } from '@capacitor/core';
import { downloadImage, type ImageSaver } from '@spacecraft/planner/feature';

/** Exports go here in the app's cache, emptied before each one so old images don't pile up. */
const EXPORT_DIR = 'exports';

/**
 * Android: writes the image or document to the app's private cache and opens the share sheet, so the user chooses where it
 * goes (Photos, Files, a message). Nothing is written to shared storage without that choice, and no storage
 * permission is needed. The cache file is shared through the app's FileProvider, one URI grant at a time. In a
 * browser (`nx serve mobile`) it downloads instead.
 */
export function createImageShare(native = Capacitor.isNativePlatform()): ImageSaver {
  if (!native) return downloadImage;
  return {
    async save(image, fileName) {
      const [{ Directory, Filesystem }, { Share }] = await Promise.all([
        import('@capacitor/filesystem'),
        import('@capacitor/share'),
      ]);
      try {
        await Filesystem.rmdir({ path: EXPORT_DIR, directory: Directory.Cache, recursive: true });
      } catch {
        // Nothing to clear yet.
      }
      const { uri } = await Filesystem.writeFile({
        path: `${EXPORT_DIR}/${fileName}`,
        data: await toBase64(image),
        directory: Directory.Cache,
        recursive: true,
      });
      try {
        await Share.share({ title: fileName, files: [uri], dialogTitle: 'Save or share' });
        return 'shared';
      } catch (error) {
        if (isCancelled(error)) return 'cancelled';
        throw error;
      }
    },
  };
}

/** The Share plugin rejects with "Share canceled" when the user closes the sheet. */
export function isCancelled(error: unknown): boolean {
  return error instanceof Error && /cancel/i.test(error.message);
}

/** Base64 without the data-URL prefix, as Filesystem.writeFile expects for binary data. */
export function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('The image could not be read.'));
    reader.onload = () => {
      const url = String(reader.result);
      resolve(url.slice(url.indexOf(',') + 1));
    };
    reader.readAsDataURL(blob);
  });
}
