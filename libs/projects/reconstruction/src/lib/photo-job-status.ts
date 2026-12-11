import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import type { ReconstructionSummary } from '@spacecraft/shared/models';
import { RUNNING_STATUSES, WAITING_STATUSES } from './reconstruction-model';
import { ReconstructionApi } from './reconstruction-api';

/**
 * A one-line note on the room page about this room's photo job (PLAN section 15.1, step 5): still running, waiting
 * for the user, or ready to review, with a link back to the flow. Shows nothing otherwise, or if the list fails.
 */
@Component({
  selector: 'sc-photo-job-status',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (message(); as text) {
      <p class="note" role="status">
        <span>{{ text }}</span>
        <a [routerLink]="link()">{{ action() }}</a>
      </p>
    }
  `,
  styles: `
    .note {
      display: flex;
      flex-wrap: wrap;
      gap: var(--sc-space-2) var(--sc-space-3);
      align-items: baseline;
      margin: 0;
      padding: var(--sc-space-3) var(--sc-space-4);
      border: var(--sc-border-width) solid var(--sc-color-border);
      border-left: 3px solid var(--sc-color-accent-strong);
      border-radius: var(--sc-radius-md);
      background: var(--sc-color-surface);
    }
    a {
      color: var(--sc-color-accent-strong);
      font-weight: 600;
    }
  `,
})
export class PhotoJobStatusComponent {
  readonly roomId = input.required<string>();
  /** Router link to the room's photo flow (it differs between the web and Android apps). */
  readonly link = input.required<readonly string[]>();

  private readonly api = inject(ReconstructionApi);
  private readonly job = signal<ReconstructionSummary | null>(null);

  protected readonly message = computed(() => {
    const job = this.job();
    if (!job) return null;
    if (RUNNING_STATUSES.includes(job.status)) return 'Your 3D room from photos is being made.';
    return job.status === 'proposed'
      ? 'Your 3D room from photos is ready to review.'
      : 'Some photos need your attention.';
  });
  protected readonly action = computed(() => (this.job()?.status === 'proposed' ? 'Review' : 'Open'));

  constructor() {
    effect(() => {
      const roomId = this.roomId();
      untracked(() => {
        this.job.set(null);
        this.api.list(roomId).then(
          (jobs) => {
            if (this.roomId() !== roomId) return;
            const open = jobs.find(
              (j) => RUNNING_STATUSES.includes(j.status) || WAITING_STATUSES.includes(j.status),
            );
            this.job.set(open ?? null);
          },
          () => undefined, // The note is a convenience; the flow itself shows errors.
        );
      });
    });
  }
}
