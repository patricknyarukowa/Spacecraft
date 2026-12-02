import { HttpClient, HttpHeaders, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { API_CONFIG, ApiError, apiUrl } from '@spacecraft/shared/data-access';
import type {
  AcceptedResponse,
  AdminUserDetail,
  AuditLogFilters,
  CatalogueCategory,
  CatalogueItemRequest,
  CatalogueItemResponse,
  PagedResponseOfAdminUserSummary,
  PagedResponseOfAuditLogEntry,
  PagedResponseOfCatalogueItemResponse,
  RoomTemplateRequest,
  RoomTemplateResponse,
  UserStatus,
} from '@spacecraft/shared/models';
import { firstValueFrom, type Observable } from 'rxjs';

export interface Paged<T> {
  readonly items: readonly T[];
  readonly page: number;
  readonly pageSize: number;
  readonly totalCount: number;
}

/** Sortable user columns; a leading '-' sorts descending (server allow-lists the names). */
export type AdminUserSort = 'name' | 'email' | 'createdAt' | 'lastLoginAt';

export interface AdminUserQuery {
  readonly search?: string | null;
  readonly status?: UserStatus | null;
  readonly role?: string | null;
  readonly sort?: `${'' | '-'}${AdminUserSort}` | null;
  readonly page?: number | null;
  readonly pageSize?: number | null;
}

export interface AuditLogQuery {
  readonly actorUserId?: string | null;
  readonly action?: string | null;
  readonly targetType?: string | null;
  readonly targetId?: string | null;
  /** ISO 8601 instants. */
  readonly from?: string | null;
  readonly to?: string | null;
  readonly page?: number | null;
  readonly pageSize?: number | null;
}

export interface CatalogueQuery {
  readonly search?: string | null;
  readonly category?: CatalogueCategory | null;
  readonly maxWidthMm?: number | null;
  readonly maxDepthMm?: number | null;
  readonly includeRetired?: boolean | null;
  readonly page?: number | null;
  readonly pageSize?: number | null;
}

/** Licences the server accepts (CatalogueRules.Licences); CC-BY variants need an attribution. */
export const CATALOGUE_LICENCES = [
  'CC0-1.0',
  'CC-BY-3.0',
  'CC-BY-4.0',
  'MIT',
  'Apache-2.0',
  'Original',
] as const;
export const CATALOGUE_CATEGORIES: readonly CatalogueCategory[] = [
  'bedroom',
  'living',
  'kitchen',
  'bathroom',
  'office',
  'decor',
];

export function requiresAttribution(licence: string): boolean {
  return licence.startsWith('CC-BY');
}

/**
 * Typed client for `/api/v1/admin/*`. Every call carries the access token through the auth interceptor; the
 * server enforces the Admin policy, so this client is not a security boundary. Failures become {@link ApiError}.
 */
@Injectable({ providedIn: 'root' })
export class AdminApi {
  private readonly http = inject(HttpClient);
  private readonly config = inject(API_CONFIG);

  // ---- Users
  listUsers(query: AdminUserQuery): Promise<PagedResponseOfAdminUserSummary> {
    return this.call(
      this.http.get<PagedResponseOfAdminUserSummary>(this.url('/users'), { params: toParams(query) }),
    );
  }

  getUser(id: string): Promise<AdminUserDetail> {
    return this.call(this.http.get<AdminUserDetail>(this.url(`/users/${encodeURIComponent(id)}`)));
  }

  deactivateUser(id: string): Promise<AdminUserDetail> {
    return this.call(
      this.http.post<AdminUserDetail>(this.url(`/users/${encodeURIComponent(id)}/deactivate`), null),
    );
  }

  activateUser(id: string): Promise<AdminUserDetail> {
    return this.call(
      this.http.post<AdminUserDetail>(this.url(`/users/${encodeURIComponent(id)}/activate`), null),
    );
  }

  sendPasswordResetEmail(id: string): Promise<AcceptedResponse> {
    return this.call(
      this.http.post<AcceptedResponse>(
        this.url(`/users/${encodeURIComponent(id)}/password-reset-email`),
        null,
      ),
    );
  }

  /** The password goes only in this request body; it is never returned or stored client-side. */
  setTemporaryPassword(id: string, temporaryPassword: string): Promise<void> {
    return this.call(
      this.http.post<void>(this.url(`/users/${encodeURIComponent(id)}/temporary-password`), {
        temporaryPassword,
      }),
    );
  }

  // ---- Audit log
  listAuditLogs(query: AuditLogQuery): Promise<PagedResponseOfAuditLogEntry> {
    return this.call(
      this.http.get<PagedResponseOfAuditLogEntry>(this.url('/audit-logs'), { params: toParams(query) }),
    );
  }

  auditLogFilters(): Promise<AuditLogFilters> {
    return this.call(this.http.get<AuditLogFilters>(this.url('/audit-logs/filters')));
  }

  // ---- Catalogue
  listCatalogue(query: CatalogueQuery): Promise<PagedResponseOfCatalogueItemResponse> {
    return this.call(
      this.http.get<PagedResponseOfCatalogueItemResponse>(this.url('/catalogue/items'), {
        params: toParams(query),
      }),
    );
  }

  getCatalogueItem(id: string): Promise<CatalogueItemResponse> {
    return this.call(
      this.http.get<CatalogueItemResponse>(this.url(`/catalogue/items/${encodeURIComponent(id)}`)),
    );
  }

  createCatalogueItem(request: CatalogueItemRequest): Promise<CatalogueItemResponse> {
    return this.call(this.http.post<CatalogueItemResponse>(this.url('/catalogue/items'), request));
  }

  /** `version` is the item's last-seen version: a stale one fails with 412 instead of overwriting newer edits. */
  updateCatalogueItem(
    id: string,
    request: CatalogueItemRequest,
    version: string,
  ): Promise<CatalogueItemResponse> {
    const headers = new HttpHeaders({ 'If-Match': `"${version}"` });
    return this.call(
      this.http.put<CatalogueItemResponse>(this.url(`/catalogue/items/${encodeURIComponent(id)}`), request, {
        headers,
      }),
    );
  }

  uploadCatalogueModel(id: string, file: Blob, fileName: string): Promise<CatalogueItemResponse> {
    return this.call(
      this.http.put<CatalogueItemResponse>(
        this.url(`/catalogue/items/${encodeURIComponent(id)}/model`),
        toForm(file, fileName),
      ),
    );
  }

  uploadCatalogueThumbnail(id: string, file: Blob, fileName: string): Promise<CatalogueItemResponse> {
    return this.call(
      this.http.put<CatalogueItemResponse>(
        this.url(`/catalogue/items/${encodeURIComponent(id)}/thumbnail`),
        toForm(file, fileName),
      ),
    );
  }

  retireCatalogueItem(id: string): Promise<CatalogueItemResponse> {
    return this.call(
      this.http.post<CatalogueItemResponse>(
        this.url(`/catalogue/items/${encodeURIComponent(id)}/retire`),
        null,
      ),
    );
  }

  restoreCatalogueItem(id: string): Promise<CatalogueItemResponse> {
    return this.call(
      this.http.post<CatalogueItemResponse>(
        this.url(`/catalogue/items/${encodeURIComponent(id)}/restore`),
        null,
      ),
    );
  }

  // ---- Room templates
  listTemplates(): Promise<RoomTemplateResponse[]> {
    return this.call(this.http.get<RoomTemplateResponse[]>(this.url('/room-templates')));
  }

  getTemplate(id: string): Promise<RoomTemplateResponse> {
    return this.call(
      this.http.get<RoomTemplateResponse>(this.url(`/room-templates/${encodeURIComponent(id)}`)),
    );
  }

  createTemplate(request: RoomTemplateRequest): Promise<RoomTemplateResponse> {
    return this.call(this.http.post<RoomTemplateResponse>(this.url('/room-templates'), request));
  }

  updateTemplate(id: string, request: RoomTemplateRequest): Promise<RoomTemplateResponse> {
    return this.call(
      this.http.put<RoomTemplateResponse>(this.url(`/room-templates/${encodeURIComponent(id)}`), request),
    );
  }

  uploadTemplateThumbnail(id: string, file: Blob, fileName: string): Promise<RoomTemplateResponse> {
    return this.call(
      this.http.put<RoomTemplateResponse>(
        this.url(`/room-templates/${encodeURIComponent(id)}/thumbnail`),
        toForm(file, fileName),
      ),
    );
  }

  retireTemplate(id: string): Promise<RoomTemplateResponse> {
    return this.call(
      this.http.post<RoomTemplateResponse>(
        this.url(`/room-templates/${encodeURIComponent(id)}/retire`),
        null,
      ),
    );
  }

  restoreTemplate(id: string): Promise<RoomTemplateResponse> {
    return this.call(
      this.http.post<RoomTemplateResponse>(
        this.url(`/room-templates/${encodeURIComponent(id)}/restore`),
        null,
      ),
    );
  }

  /** Media URLs from the API are server-relative (`/media/...`); the mobile app would need the API origin. */
  mediaUrl(path: string | null): string | null {
    return path && path.startsWith('/media/') ? apiUrl(this.config, path as `/${string}`) : null;
  }

  private url(path: `/${string}`): string {
    return apiUrl(this.config, `/api/v1/admin${path}`);
  }

  private async call<T>(request: Observable<T>): Promise<T> {
    try {
      return await firstValueFrom(request);
    } catch (error) {
      throw ApiError.from(error);
    }
  }
}

/** Query parameters from defined, non-empty values only. */
export function toParams(query: object): HttpParams {
  let params = new HttpParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === null || value === undefined || value === '') {
      continue;
    }
    params = params.set(key, String(value));
  }
  return params;
}

function toForm(file: Blob, fileName: string): FormData {
  const form = new FormData();
  form.append('file', file, fileName);
  return form;
}
