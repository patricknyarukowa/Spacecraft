import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { AcceptedResponse, AccountResponse } from '@spacecraft/shared/models';
import { firstValueFrom, type Observable } from 'rxjs';
import { API_CONFIG, apiUrl } from '../api-config';
import { ApiError } from '../api-error';
import { AuthService } from './auth.service';
import { PRIVACY_NOTICE_VERSION } from './privacy';

/** Self-service account operations. Requests carry the access token via the auth interceptor. */
@Injectable({ providedIn: 'root' })
export class AccountService {
  private readonly http = inject(HttpClient);
  private readonly config = inject(API_CONFIG);
  private readonly auth = inject(AuthService);

  async get(): Promise<AccountResponse> {
    const account = await this.call(this.http.get<AccountResponse>(this.url('')));
    this.auth.updateUser(account);
    return account;
  }

  async updateProfile(displayName: string): Promise<AccountResponse> {
    const account = await this.call(this.http.put<AccountResponse>(this.url(''), { displayName }));
    this.auth.updateUser(account);
    return account;
  }

  async recordPhotoConsent(version: number): Promise<AccountResponse> {
    const account = await this.call(this.http.post<AccountResponse>(this.url('/photo-consent'), { version }));
    this.auth.updateUser(account);
    return account;
  }

  /** Withdraws photo consent: new uploads need consent again; stored photos are kept until deleted. */
  async withdrawPhotoConsent(): Promise<AccountResponse> {
    const account = await this.call(this.http.delete<AccountResponse>(this.url('/photo-consent')));
    this.auth.updateUser(account);
    return account;
  }

  /** Records that the user has read the current privacy notice (asked once after it changes). */
  async acceptPrivacyNotice(): Promise<AccountResponse> {
    const account = await this.call(
      this.http.post<AccountResponse>(this.url('/privacy-notice'), { version: PRIVACY_NOTICE_VERSION }),
    );
    this.auth.updateUser(account);
    return account;
  }

  /** Ends every session on every device, including this one. */
  async logoutEverywhere(): Promise<void> {
    await this.call(this.http.post<void>(this.url('/logout-everywhere'), null));
    await this.auth.endSession('signed-out');
  }

  /** Permanently deletes the account and all its data (POPIA right to erasure). */
  async deleteAccount(password: string): Promise<AcceptedResponse> {
    const result = await this.call(this.http.delete<AcceptedResponse>(this.url(''), { body: { password } }));
    await this.auth.endSession('signed-out');
    return result;
  }

  private url(suffix: '' | `/${string}`): string {
    return apiUrl(this.config, `/api/v1/account${suffix}`);
  }

  private async call<T>(request: Observable<T>): Promise<T> {
    try {
      return await firstValueFrom(request);
    } catch (error) {
      throw ApiError.from(error);
    }
  }
}
