import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { AccountResponse, PrivacyContactsResponse } from '@spacecraft/shared/models';
import { firstValueFrom } from 'rxjs';
import { API_CONFIG, apiUrl } from '../api-config';
import { ApiError } from '../api-error';

/**
 * The privacy notice version people acknowledge at registration (PrivacyNotice.CurrentNoticeVersion, ADR-104).
 * Bump both together when the notice changes; signed-in users are then asked to read it once more.
 */
export const PRIVACY_NOTICE_VERSION = 3;

/** True when a signed-in user has not yet acknowledged the current notice (accounts from before it changed). */
export function needsPrivacyNotice(user: AccountResponse | null | undefined): boolean {
  return !!user && user.privacyNoticeVersion !== PRIVACY_NOTICE_VERSION;
}

/** The responsible party and Information Officer the notice names (POPIA section 18). Public, from configuration. */
@Injectable({ providedIn: 'root' })
export class LegalService {
  private readonly http = inject(HttpClient);
  private readonly config = inject(API_CONFIG);

  async privacyContacts(): Promise<PrivacyContactsResponse> {
    try {
      return await firstValueFrom(
        this.http.get<PrivacyContactsResponse>(apiUrl(this.config, '/api/v1/legal/privacy-contacts')),
      );
    } catch (error) {
      throw ApiError.from(error);
    }
  }
}
