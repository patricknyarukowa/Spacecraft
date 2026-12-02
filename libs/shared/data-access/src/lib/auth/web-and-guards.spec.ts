import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import {
  Router,
  provideRouter,
  type ActivatedRouteSnapshot,
  type RouterStateSnapshot,
  type UrlTree,
} from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { provideApiConfig } from '../api-config';
import { ApiError } from '../api-error';
import { AuthService } from './auth.service';
import { adminGuard, authGuard, guestGuard, passwordChangeGuard, safeReturnUrl } from './guards';
import { provideWebAuth } from './provide-auth';
import { MobileTokenStore, SECURE_STORAGE, TokenStore } from './token-store';

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('WebTokenStore and AuthService on the web', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    for (const name of ['XSRF-TOKEN', '__Secure-sc_session']) {
      document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
    }
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideApiConfig({ baseUrl: '' }),
        provideWebAuth(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    vi.restoreAllMocks();
  });

  it('skips the silent refresh for visitors who never signed in', async () => {
    const auth = TestBed.inject(AuthService);
    await auth.restore();
    expect(auth.status()).toBe('anonymous');
  });

  it('primes the antiforgery cookie, then refreshes with no body (the cookie is the credential)', async () => {
    // jsdom's test origin is not secure, so it refuses __Secure- cookies; stub what the browser would expose.
    vi.spyOn(document, 'cookie', 'get').mockReturnValue('__Secure-sc_session=1');
    const auth = TestBed.inject(AuthService);
    const restoring = auth.restore();
    await settle();

    http.expectOne('/api/v1/auth/csrf').flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    const refresh = http.expectOne('/api/v1/auth/refresh');
    expect(refresh.request.body).toBeNull();
    refresh.flush({
      accessToken: 'at',
      expiresIn: 600,
      user: { id: '1', email: 'a@b.co', displayName: 'A', roles: ['User'], photoConsentVersion: null },
    });
    await restoring;

    expect(auth.isAuthenticated()).toBe(true);
  });

  it('serialises refreshes through the Web Locks API when available', async () => {
    const request = vi.fn((_name: string, work: () => Promise<unknown>) => work());
    Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });
    try {
      const result = await TestBed.inject(TokenStore).exclusive(() => Promise.resolve(42));
      expect(result).toBe(42);
      expect(request).toHaveBeenCalledWith('sc-auth-refresh', expect.any(Function));
    } finally {
      Reflect.deleteProperty(navigator, 'locks');
    }
  });

  it('reads the session hint and expires it on sign-out', async () => {
    vi.spyOn(document, 'cookie', 'get').mockReturnValue('XSRF-TOKEN=abc; __Secure-sc_session=1');
    const set = vi.spyOn(document, 'cookie', 'set').mockImplementation(() => undefined);
    const store = TestBed.inject(TokenStore);

    expect(await store.mayHaveSession()).toBe(true);
    await store.write(null);

    expect(set).toHaveBeenCalledWith(
      expect.stringMatching(/^__Secure-sc_session=; Max-Age=0; Path=\/; Secure/),
    );
  });
});

describe('MobileTokenStore', () => {
  it('runs exclusive work one at a time, even after a failure', async () => {
    TestBed.configureTestingModule({
      providers: [
        { provide: SECURE_STORAGE, useValue: { get: vi.fn(), set: vi.fn(), remove: vi.fn() } },
        MobileTokenStore,
      ],
    });
    const store = TestBed.inject(MobileTokenStore);
    const order: string[] = [];
    let release!: () => void;
    const first = store.exclusive(
      () =>
        new Promise<void>((resolve, reject) => {
          order.push('first-start');
          release = () => reject(new Error('boom'));
          void resolve;
        }),
    );
    const second = store.exclusive(async () => order.push('second'));
    await settle();
    expect(order).toEqual(['first-start']);

    release();
    await expect(first).rejects.toThrow('boom');
    await second;
    expect(order).toEqual(['first-start', 'second']);
  });
});

describe('safeReturnUrl', () => {
  it.each([
    ['/app/projects', '/app/projects'],
    ['/app?x=1#y', '/app?x=1#y'],
    ['//evil.example', '/app'],
    ['/\\evil.example', '/app'],
    ['https://evil.example', '/app'],
    ['javascript:alert(1)', '/app'],
    [undefined, '/app'],
    [['/app'], '/app'],
  ])('%j -> %j', (input, expected) => {
    expect(safeReturnUrl(input, '/app')).toBe(expected);
  });
});

describe('guards', () => {
  const route = {} as ActivatedRouteSnapshot;
  const state = { url: '/app/account' } as RouterStateSnapshot;
  let auth: {
    restore: () => Promise<void>;
    isAuthenticated: () => boolean;
    isAdmin: () => boolean;
    passwordChangePending: () => boolean;
  };

  function run(guard: typeof authGuard) {
    return TestBed.runInInjectionContext(() => guard(route, state)) as Promise<boolean | UrlTree>;
  }

  async function asUrl(result: Promise<boolean | UrlTree>) {
    const value = await result;
    return typeof value === 'boolean' ? value : TestBed.inject(Router).serializeUrl(value);
  }

  beforeEach(() => {
    auth = {
      restore: () => Promise.resolve(),
      isAuthenticated: () => false,
      isAdmin: () => false,
      passwordChangePending: () => false,
    };
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: AuthService, useValue: auth }],
    });
  });

  it('authGuard sends anonymous users to sign-in with a return URL', async () => {
    expect(await asUrl(run(authGuard))).toBe('/auth/login?returnUrl=%2Fapp%2Faccount');
    auth.isAuthenticated = () => true;
    expect(await asUrl(run(authGuard))).toBe(true);
  });

  it('guestGuard sends signed-in users to the app', async () => {
    expect(await asUrl(run(guestGuard))).toBe(true);
    auth.isAuthenticated = () => true;
    expect(await asUrl(run(guestGuard))).toBe('/app');
  });

  it('adminGuard requires the Admin role', async () => {
    expect(await asUrl(run(adminGuard))).toBe('/auth/login?returnUrl=%2Fapp%2Faccount');
    auth.isAuthenticated = () => true;
    expect(await asUrl(run(adminGuard))).toBe('/app');
    auth.isAdmin = () => true;
    expect(await asUrl(run(adminGuard))).toBe(true);
  });

  it('passwordChangeGuard allows a pending challenge or a session', async () => {
    expect(await asUrl(run(passwordChangeGuard))).toBe('/auth/login');
    auth.passwordChangePending = () => true;
    expect(await asUrl(run(passwordChangeGuard))).toBe(true);
  });
});

describe('ApiError', () => {
  it('reads problem details, codes and field errors', () => {
    const error = ApiError.from(
      new HttpErrorResponse({
        status: 400,
        error: { title: 'Invalid', errors: { Password: ['Too short.'] }, code: 'validation' },
      }),
    );
    expect(error.code).toBe('validation');
    expect(error.fieldError('password')).toBe('Too short.');
    expect(error.fieldError('email')).toBeNull();
  });

  it('describes network failures and rate limits in plain language', () => {
    expect(ApiError.from(new HttpErrorResponse({ status: 0 })).userMessage).toContain('could not reach');
    expect(ApiError.from(new HttpErrorResponse({ status: 429 })).userMessage).toContain('Too many attempts');
    expect(ApiError.from(new Error('x')).isNetworkError).toBe(true);
  });
});
