import { SecureStorage as Keystore } from '@aparajita/capacitor-secure-storage';
import { Capacitor } from '@capacitor/core';
import type { SecureStorage } from '@spacecraft/shared/data-access';

/**
 * Refresh-token storage for the Android app: the Keystore-backed secure storage plugin on a device (PLAN 4.3).
 *
 * The plugin's *web* fallback writes to localStorage, which CLAUDE.md section 7 forbids for tokens, so in a browser
 * preview (`nx serve mobile`) tokens are kept in memory only and a reload signs you out.
 */
export function createSecureStorage(native = Capacitor.isNativePlatform()): SecureStorage {
  return native ? keystoreStorage() : memoryStorage();
}

function keystoreStorage(): SecureStorage {
  return {
    async get(key) {
      const value = await Keystore.get(key, false, false);
      return typeof value === 'string' ? value : null;
    },
    set: (key, value) => Keystore.set(key, value, false, false),
    async remove(key) {
      await Keystore.remove(key, false);
    },
  };
}

export function memoryStorage(): SecureStorage {
  const values = new Map<string, string>();
  return {
    get: (key) => Promise.resolve(values.get(key) ?? null),
    set: (key, value) => {
      values.set(key, value);
      return Promise.resolve();
    },
    remove: (key) => {
      values.delete(key);
      return Promise.resolve();
    },
  };
}
