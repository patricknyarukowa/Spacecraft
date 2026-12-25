import { HttpClient, HttpContext, HttpContextToken, HttpHeaders } from '@angular/common/http';
import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import type {
  AcceptedResponse,
  AccountResponse,
  AuthSession,
  LoginResponse,
  RefreshRequest,
  TwoFactorLoginRequest,
} from '@spacecraft/shared/models';
import { Subject, firstValueFrom } from 'rxjs';
import { API_CONFIG, apiUrl } from '../api-config';
import { ApiError } from '../api-error';
import { PRIVACY_NOTICE_VERSION } from './privacy';
import { TokenStore } from './token-store';

/** Requests flagged with this are sent without the access token (anonymous auth endpoints, explicit headers). */
export const SKIP_AUTH = new HttpContextToken<boolean>(() => false);
/** Requests flagged with this never trigger a refresh-and-retry on 401 (the auth endpoints themselves). */
export const SKIP_REFRESH = new HttpContextToken<boolean>(() => false);

export type AuthStatus = 'unknown' | 'authenticated' | 'anonymous';
export type SessionEndReason = 'expired' | 'signed-out';
export type LoginResult = 'signed-in' | 'password-change' | 'two-factor';

export const ADMIN_ROLE = 'Admin';

/** Refresh this long before the access token expires, so requests rarely meet a 401. */
const REFRESH_LEAD_MS = 60_000;
const MIN_REFRESH_DELAY_MS = 5_000;

interface ActiveSession {
  readonly accessToken: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly user: AccountResponse;
}

/** A short-lived token from sign-in: for a forced password change, or for the second sign-in step. */
interface Challenge {
  readonly token: string;
  readonly expiresAt: number;
}

/**
 * Session state for both apps (PLAN 4.3, 7.2). The access token lives only in a signal; the refresh token is
 * owned by the platform {@link TokenStore}. Refreshes are single-flight within the page and exclusive across
 * tabs. Both apps refresh on a 401. Android also refreshes shortly before expiry; the web app refreshes on the
 * person's activity instead ({@link IdleSession}), so an unattended page doesn't keep its session alive.
 */
@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly http = inject(HttpClient);
  private readonly config = inject(API_CONFIG);
  private readonly store = inject(TokenStore);

  private readonly session = signal<ActiveSession | null>(null);
  private readonly challenge = signal<Challenge | null>(null);
  private readonly twoFactorChallenge = signal<Challenge | null>(null);
  private readonly state = signal<AuthStatus>('unknown');
  private readonly ended = new Subject<SessionEndReason>();

  private refreshInFlight: Promise<boolean> | null = null;
  private restoring: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private mayRefresh: () => boolean = () => true;
  /** Counts ended sessions, so a refresh answered after its session ended can't bring it back. */
  private endings = 0;

  readonly status = this.state.asReadonly();
  readonly user = computed(() => this.session()?.user ?? null);
  readonly isAuthenticated = computed(() => this.state() === 'authenticated');
  readonly isAdmin = computed(() => this.user()?.roles.includes(ADMIN_ROLE) ?? false);
  readonly passwordChangePending = computed(() => this.challenge() !== null);
  /** The password was right and a code from the authenticator app (or a recovery code) is needed (ADR-105). */
  readonly twoFactorPending = computed(() => this.twoFactorChallenge() !== null);
  /** Emits when an authenticated session ends (sign-out, expiry, revocation elsewhere). */
  readonly sessionEnded = this.ended.asObservable();

  constructor() {
    inject(DestroyRef).onDestroy(() => this.clearTimer());
  }

  accessToken(): string | null {
    return this.session()?.accessToken ?? null;
  }

  /** How long ago this page's session was issued or refreshed; `null` when signed out. */
  sessionAgeMs(): number | null {
    const session = this.session();
    return session && Date.now() - session.issuedAt;
  }

  /** Installs a check that can refuse refreshes: past the idle limit nothing may extend the session. */
  guardRefresh(allowed: () => boolean): void {
    this.mayRefresh = allowed;
  }

  /** Restores a previous session silently. Idempotent; guards await it. */
  restore(): Promise<void> {
    this.restoring ??= (async () => {
      if (this.state() !== 'unknown') {
        return;
      }
      const ok = (await this.store.mayHaveSession()) && (await this.refresh());
      if (!ok && this.state() === 'unknown') {
        this.state.set('anonymous');
      }
    })();
    return this.restoring;
  }

  async login(email: string, password: string): Promise<LoginResult> {
    this.twoFactorChallenge.set(null);
    const response = await this.post<LoginResponse>('/api/v1/auth/login', {
      email,
      password,
      client: this.store.client,
    });
    return this.handleLogin(response);
  }

  /** The second sign-in step, with a six-digit code or a recovery code. */
  async completeTwoFactor(code: string): Promise<LoginResult> {
    const challenge = this.twoFactorChallenge();
    if (!challenge || challenge.expiresAt <= Date.now()) {
      this.twoFactorChallenge.set(null);
      throw new ApiError(401, 'challenge_expired', 'Your sign-in expired. Please sign in again.', null, {});
    }
    const body: TwoFactorLoginRequest = { code, client: this.store.client };
    try {
      const response = await this.post<LoginResponse>(
        '/api/v1/auth/login/two-factor',
        body,
        new HttpHeaders({ Authorization: `Bearer ${challenge.token}` }),
      );
      this.twoFactorChallenge.set(null);
      return await this.handleLogin(response);
    } catch (error) {
      const apiError = ApiError.from(error);
      if (apiError.status === 401) {
        this.twoFactorChallenge.set(null);
      }
      throw apiError;
    }
  }

  /** Abandons a half-finished sign-in. */
  cancelTwoFactor(): void {
    this.twoFactorChallenge.set(null);
  }

  /** Takes over a session the server issued outside sign-in (turning on two-step verification ends the old one). */
  adoptSession(session: AuthSession): Promise<void> {
    return this.applySession(session);
  }

  register(email: string, password: string, displayName: string): Promise<AcceptedResponse> {
    // Registering means the person ticked "I have read the privacy notice"; the server records which version (ADR-104).
    return this.post<AcceptedResponse>('/api/v1/auth/register', {
      email,
      password,
      displayName,
      privacyNoticeVersion: PRIVACY_NOTICE_VERSION,
    });
  }

  async confirmEmail(userId: string, token: string): Promise<void> {
    await this.post<void>('/api/v1/auth/confirm-email', { userId, token });
  }

  resendConfirmation(email: string): Promise<AcceptedResponse> {
    return this.post<AcceptedResponse>('/api/v1/auth/resend-confirmation', { email });
  }

  forgotPassword(email: string): Promise<AcceptedResponse> {
    return this.post<AcceptedResponse>('/api/v1/auth/forgot-password', { email });
  }

  async resetPassword(email: string, token: string, newPassword: string): Promise<void> {
    await this.post<void>('/api/v1/auth/reset-password', { email, token, newPassword });
  }

  /**
   * Changes the password. During a forced change the scoped token from sign-in is used and no current password
   * is needed; otherwise the current password is required. Either way the server ends every other session
   * and returns a fresh one for this device.
   */
  async changePassword(currentPassword: string | null, newPassword: string): Promise<void> {
    const challenge = this.challenge();
    if (challenge && challenge.expiresAt <= Date.now()) {
      this.challenge.set(null);
      throw new ApiError(401, 'change_expired', 'Your sign-in expired. Please sign in again.', null, {});
    }
    const token = challenge?.token ?? this.accessToken();
    const session = await this.post<AuthSession>(
      '/api/v1/auth/change-password',
      { currentPassword: challenge ? null : currentPassword, newPassword, client: this.store.client },
      token ? new HttpHeaders({ Authorization: `Bearer ${token}` }) : undefined,
    );
    this.challenge.set(null);
    await this.applySession(session);
  }

  /** Single-flight refresh. Resolves `true` when a new session was obtained. */
  refresh(): Promise<boolean> {
    this.refreshInFlight ??= this.store
      .exclusive(() => (this.mayRefresh() ? this.doRefresh() : Promise.resolve(false)))
      .finally(() => (this.refreshInFlight = null));
    return this.refreshInFlight;
  }

  async logout(): Promise<void> {
    try {
      await this.store.prepare();
      const refreshToken = await this.store.read();
      await this.post<void>('/api/v1/auth/logout', this.refreshBody(refreshToken));
    } catch {
      // Signing out locally must always succeed, even offline; the server session then simply expires.
    }
    await this.endSession('signed-out');
  }

  /**
   * Signs out like {@link logout}, but never takes longer than `limitMs`, whatever the network does. It waits its turn
   * behind a running refresh, so the server sees the current token, and it won't start revoking after giving up:
   * someone may have signed in again by then.
   */
  async logoutWithin(limitMs: number): Promise<void> {
    let gaveUp = false;
    const revoke = this.store.exclusive(async () => {
      if (gaveUp) return;
      await this.store.prepare();
      const refreshToken = await this.store.read();
      if (gaveUp) return;
      await this.post<void>('/api/v1/auth/logout', this.refreshBody(refreshToken));
    });
    await withTimeLimit(revoke, limitMs, undefined).catch(() => undefined);
    gaveUp = true;
    await this.endSession('signed-out');
  }

  /** Clears local state after the server has ended the session (sign-out everywhere, account deletion). */
  async endSession(reason: SessionEndReason): Promise<void> {
    const wasAuthenticated = this.state() === 'authenticated';
    this.endings++;
    this.clearTimer();
    this.session.set(null);
    this.challenge.set(null);
    this.twoFactorChallenge.set(null);
    this.state.set('anonymous');
    await this.store.write(null);
    if (wasAuthenticated) {
      this.ended.next(reason);
    }
  }

  /** Reflects a profile change without a new session. */
  updateUser(user: AccountResponse): void {
    const current = this.session();
    if (current) {
      this.session.set({ ...current, user });
    }
  }

  private async doRefresh(): Promise<boolean> {
    const endings = this.endings;
    try {
      await this.store.prepare();
      const refreshToken = await this.store.read();
      if (this.store.client === 'mobile' && !refreshToken) {
        await this.endSession('expired');
        return false;
      }
      const session = await this.post<AuthSession>('/api/v1/auth/refresh', this.refreshBody(refreshToken));
      if (endings !== this.endings) {
        await this.revokeLate(session);
        return false;
      }
      await this.applySession(session);
      return true;
    } catch (error) {
      const apiError = ApiError.from(error);
      if (endings !== this.endings) {
        return false;
      }
      if (apiError.status === 401 || apiError.status === 403) {
        await this.endSession('expired');
      } else if (this.state() === 'unknown') {
        // Offline at start-up: treat as signed out for now but keep the stored token for the next attempt.
        this.state.set('anonymous');
      }
      return false;
    }
  }

  /**
   * A refresh answered after its session ended has still given the browser a live token (on the web, a new cookie).
   * Left alone it would sign the next person at this computer in, so it is revoked, before the refresh lock is let go.
   */
  private async revokeLate(session: AuthSession): Promise<void> {
    try {
      await this.post<void>('/api/v1/auth/logout', this.refreshBody(session.refreshToken ?? null));
    } catch {
      // Unreachable: the token expires by itself.
    }
  }

  private async handleLogin(response: LoginResponse): Promise<LoginResult> {
    if (response.session) {
      await this.applySession(response.session);
      return 'signed-in';
    }
    if (response.passwordChange) {
      this.challenge.set(toChallenge(response.passwordChange.changeToken, response.passwordChange.expiresIn));
      return 'password-change';
    }
    if (response.twoFactor) {
      this.twoFactorChallenge.set(
        toChallenge(response.twoFactor.challengeToken, response.twoFactor.expiresIn),
      );
      return 'two-factor';
    }
    throw new ApiError(500, null, 'Unexpected sign-in response.', null, {});
  }

  private refreshBody(refreshToken: string | null): RefreshRequest | null {
    return this.store.client === 'mobile' ? { refreshToken } : null;
  }

  private async applySession(session: AuthSession): Promise<void> {
    const expiresInMs = session.expiresIn * 1000;
    this.session.set({
      accessToken: session.accessToken,
      issuedAt: Date.now(),
      expiresAt: Date.now() + expiresInMs,
      user: session.user,
    });
    this.state.set('authenticated');
    await this.store.write(session.refreshToken);
    this.clearTimer();
    if (this.store.client === 'web') {
      return; // IdleSession refreshes on activity; anything else refreshes on a 401.
    }
    this.timer = setTimeout(
      () => void this.refresh(),
      Math.max(expiresInMs - REFRESH_LEAD_MS, MIN_REFRESH_DELAY_MS),
    );
  }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private async post<T>(path: `/${string}`, body: unknown, headers?: HttpHeaders): Promise<T> {
    const context = new HttpContext().set(SKIP_REFRESH, true).set(SKIP_AUTH, true);
    try {
      return await firstValueFrom(this.http.post<T>(apiUrl(this.config, path), body, { context, headers }));
    } catch (error) {
      throw ApiError.from(error);
    }
  }
}

/** Resolves with `fallback` when `work` takes longer than `limitMs`; the work itself is not cancelled. */
export function withTimeLimit<T>(work: Promise<T>, limitMs: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), limitMs);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

function toChallenge(token: string, expiresIn: number): Challenge {
  return { token, expiresAt: Date.now() + expiresIn * 1000 };
}
