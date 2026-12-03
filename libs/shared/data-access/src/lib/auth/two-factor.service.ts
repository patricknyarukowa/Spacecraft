import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  DisableTwoFactorRequest,
  EnableTwoFactorRequest,
  RecoveryCodesResponse,
  TwoFactorEnabledResponse,
  TwoFactorSetupResponse,
  TwoFactorStatusResponse,
} from '@spacecraft/shared/models';
import { firstValueFrom, type Observable } from 'rxjs';
import { API_CONFIG, apiUrl } from '../api-config';
import { ApiError } from '../api-error';
import { AuthService } from './auth.service';
import { TokenStore } from './token-store';

/** An admin's own two-step verification settings (ADR-105). The server refuses these for other users. */
@Injectable({ providedIn: 'root' })
export class TwoFactorService {
  private readonly http = inject(HttpClient);
  private readonly config = inject(API_CONFIG);
  private readonly auth = inject(AuthService);
  private readonly store = inject(TokenStore);

  status(): Promise<TwoFactorStatusResponse> {
    return this.call(this.http.get<TwoFactorStatusResponse>(this.url('')));
  }

  /** A new secret for the authenticator app; it only takes effect once {@link enable} confirms a code from it. */
  setup(): Promise<TwoFactorSetupResponse> {
    return this.call(this.http.post<TwoFactorSetupResponse>(this.url('/setup'), null));
  }

  /**
   * Turns it on. The server ends every session, including this one, and returns a fresh verified session,
   * which replaces the current one. Resolves with the recovery codes, which are shown only now.
   */
  async enable(code: string): Promise<readonly string[]> {
    const body: EnableTwoFactorRequest = { code, client: this.store.client };
    const result = await this.call(this.http.post<TwoFactorEnabledResponse>(this.url('/enable'), body));
    await this.auth.adoptSession(result.session);
    return result.recoveryCodes;
  }

  async disable(password: string, code: string): Promise<void> {
    const body: DisableTwoFactorRequest = { password, code };
    await this.call(this.http.post<void>(this.url('/disable'), body));
    const user = this.auth.user();
    if (user) {
      this.auth.updateUser({ ...user, twoFactorEnabled: false });
    }
  }

  /** Replaces every recovery code; the old ones stop working. */
  async regenerateRecoveryCodes(code: string): Promise<readonly string[]> {
    const result = await this.call(
      this.http.post<RecoveryCodesResponse>(this.url('/recovery-codes'), { code }),
    );
    return result.recoveryCodes;
  }

  private url(suffix: '' | `/${string}`): string {
    return apiUrl(this.config, `/api/v1/account/two-factor${suffix}`);
  }

  private async call<T>(request: Observable<T>): Promise<T> {
    try {
      return await firstValueFrom(request);
    } catch (error) {
      throw ApiError.from(error);
    }
  }
}
