import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { API_CONFIG, ApiError, apiUrl } from '@spacecraft/shared/data-access';
import type {
  AcceptReconstructionRequest,
  AcceptReconstructionResponse,
  ReconstructionCapabilities,
  ReconstructionResponse,
  ReconstructionSummary,
  StartReconstructionRequest,
} from '@spacecraft/shared/models';
import { Observable, firstValueFrom } from 'rxjs';

/**
 * Typed client for rooms from photos (PLAN section 15.4). The server enforces ownership (404 for anything that isn't
 * yours) and the start limits; failures become {@link ApiError}.
 */
@Injectable({ providedIn: 'root' })
export class ReconstructionApi {
  private readonly http = inject(HttpClient);
  private readonly config = inject(API_CONFIG);

  capabilities(): Promise<ReconstructionCapabilities> {
    return this.call(this.http.get<ReconstructionCapabilities>(this.url('/reconstructions/capabilities')));
  }

  start(roomId: string, request: StartReconstructionRequest): Promise<ReconstructionResponse> {
    return this.call(
      this.http.post<ReconstructionResponse>(this.url(`/rooms/${enc(roomId)}/reconstructions`), request),
    );
  }

  /** The room's latest jobs, newest first. */
  list(roomId: string): Promise<ReconstructionSummary[]> {
    return this.call(
      this.http.get<ReconstructionSummary[]>(this.url(`/rooms/${enc(roomId)}/reconstructions`)),
    );
  }

  get(id: string): Promise<ReconstructionResponse> {
    return this.call(this.http.get<ReconstructionResponse>(this.url(`/reconstructions/${enc(id)}`)));
  }

  /** Build anyway after a check with warnings. */
  build(id: string): Promise<ReconstructionResponse> {
    return this.call(
      this.http.post<ReconstructionResponse>(this.url(`/reconstructions/${enc(id)}/build`), null),
    );
  }

  cancel(id: string): Promise<ReconstructionResponse> {
    return this.call(
      this.http.post<ReconstructionResponse>(this.url(`/reconstructions/${enc(id)}/cancel`), null),
    );
  }

  accept(id: string, request: AcceptReconstructionRequest): Promise<AcceptReconstructionResponse> {
    return this.call(
      this.http.post<AcceptReconstructionResponse>(this.url(`/reconstructions/${enc(id)}/accept`), request),
    );
  }

  private url(path: `/${string}`): string {
    return apiUrl(this.config, `/api/v1${path}`);
  }

  private async call<T>(request: Observable<T>): Promise<T> {
    try {
      return await firstValueFrom(request);
    } catch (error) {
      throw ApiError.from(error);
    }
  }
}

function enc(id: string): string {
  return encodeURIComponent(id);
}
