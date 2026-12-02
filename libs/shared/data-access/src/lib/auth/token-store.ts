import { HttpClient } from '@angular/common/http';
import { Injectable, InjectionToken, inject } from '@angular/core';
import type { ClientType } from '@spacecraft/shared/models';
import { firstValueFrom } from 'rxjs';
import { API_CONFIG, apiUrl } from '../api-config';

/**
 * Where the refresh token lives between page loads (PLAN 4.3, 7.2). The access token is never stored: it stays
 * in memory in {@link AuthService}.
 */
export abstract class TokenStore {
  abstract readonly client: ClientType;

  /** The refresh token to send in the body, or `null` when the browser sends it as a cookie (web). */
  abstract read(): Promise<string | null>;

  /** Persists a rotated refresh token (`null` clears it). */
  abstract write(token: string | null | undefined): Promise<void>;

  /** Whether a previous session may exist, so a silent refresh is worth attempting at start-up. */
  abstract mayHaveSession(): Promise<boolean>;

  /** Called before refresh or logout requests. */
  abstract prepare(): Promise<void>;

  /** Runs a refresh exclusively, so concurrent rotations never present an already-rotated token. */
  abstract exclusive<T>(work: () => Promise<T>): Promise<T>;
}

/** Key/value storage backed by the platform keystore. Provided by the mobile app (Capacitor plugin). */
export interface SecureStorage {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export const SECURE_STORAGE = new InjectionToken<SecureStorage>('SECURE_STORAGE');

const SESSION_HINT_COOKIE = '__Secure-sc_session';
const REFRESH_LOCK = 'sc-auth-refresh';
const XSRF_COOKIE = 'XSRF-TOKEN';

/**
 * Web: the refresh token is an HttpOnly cookie the page can never read (ADR-014). The server also sets a readable
 * `__Secure-sc_session=1` cookie with the same lifetime and no secret in it, so anonymous visitors don't make a
 * refresh call that is sure to fail. Nothing is written to localStorage.
 * Refreshes are serialised across tabs with the Web Locks API, because rotation has no reuse grace window
 * (ADR-013): two tabs refreshing at once would otherwise look like token theft and end the session.
 */
@Injectable()
export class WebTokenStore extends TokenStore {
  private readonly http = inject(HttpClient);
  private readonly config = inject(API_CONFIG);

  readonly client: ClientType = 'web';

  read(): Promise<string | null> {
    return Promise.resolve(null);
  }

  write(token: string | null | undefined): Promise<void> {
    // Both cookies are managed by the server. When signing out offline, drop the hint so the next visit
    // doesn't attempt a refresh; the HttpOnly refresh cookie then simply expires.
    if (token === null) {
      document.cookie = `${SESSION_HINT_COOKIE}=; Max-Age=0; Path=/; Secure; SameSite=Strict`;
    }
    return Promise.resolve();
  }

  mayHaveSession(): Promise<boolean> {
    return Promise.resolve(hasCookie(SESSION_HINT_COOKIE));
  }

  /** Makes sure the antiforgery cookie pair exists; refresh and logout are rejected without it. */
  async prepare(): Promise<void> {
    if (!hasCookie(XSRF_COOKIE)) {
      await firstValueFrom(this.http.get<void>(apiUrl(this.config, '/api/v1/auth/csrf')));
    }
  }

  exclusive<T>(work: () => Promise<T>): Promise<T> {
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    return locks ? locks.request(REFRESH_LOCK, () => work()) : work();
  }
}

function hasCookie(name: string): boolean {
  return document.cookie.split('; ').some((c) => c.startsWith(`${name}=`) && c.length > name.length + 1);
}

/**
 * Mobile: the refresh token is kept in Android Keystore-backed secure storage (never Preferences or
 * localStorage) and sent in the request body. A single app instance means an in-memory queue is enough.
 */
@Injectable()
export class MobileTokenStore extends TokenStore {
  private static readonly KEY = 'refresh-token';
  private readonly storage = inject(SECURE_STORAGE);
  private queue: Promise<unknown> = Promise.resolve();

  readonly client: ClientType = 'mobile';

  read(): Promise<string | null> {
    return this.storage.get(MobileTokenStore.KEY);
  }

  async write(token: string | null | undefined): Promise<void> {
    if (token === undefined) {
      return;
    }
    if (token === null) {
      await this.storage.remove(MobileTokenStore.KEY);
    } else {
      await this.storage.set(MobileTokenStore.KEY, token);
    }
  }

  async mayHaveSession(): Promise<boolean> {
    return (await this.read()) !== null;
  }

  prepare(): Promise<void> {
    return Promise.resolve();
  }

  exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => undefined);
    return run;
  }
}
