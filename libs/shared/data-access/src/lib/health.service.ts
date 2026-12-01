import { HttpClient } from '@angular/common/http';
import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import type { HealthResponse } from '@spacecraft/shared/models';
import { API_CONFIG, apiUrl } from './api-config';

export type ApiHealth = 'unknown' | 'online' | 'degraded' | 'offline';

/**
 * Tracks API readiness for the status indicator (Phase 1 end-to-end wiring).
 * `online` = ready; `degraded` = API up but a dependency is down (503); `offline` = unreachable.
 */
@Injectable({ providedIn: 'root' })
export class HealthService {
  private readonly http = inject(HttpClient);
  private readonly config = inject(API_CONFIG);
  private readonly destroyRef = inject(DestroyRef);

  private readonly state = signal<ApiHealth>('unknown');
  private timer: ReturnType<typeof setInterval> | undefined;

  readonly status = this.state.asReadonly();
  readonly isOnline = computed(() => this.state() === 'online');

  constructor() {
    this.destroyRef.onDestroy(() => this.stop());
  }

  /** Checks readiness once. */
  check(): void {
    this.http.get<HealthResponse>(apiUrl(this.config, '/health/ready')).subscribe({
      next: (body) => this.state.set(body.status === 'Healthy' ? 'online' : 'degraded'),
      error: (err: { status?: number }) => this.state.set(err.status === 503 ? 'degraded' : 'offline'),
    });
  }

  /** Checks now and then every `intervalMs` until stopped (or the service is destroyed). */
  start(intervalMs = 30_000): void {
    this.stop();
    this.check();
    this.timer = setInterval(() => this.check(), intervalMs);
  }

  stop(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
