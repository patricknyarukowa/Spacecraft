import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { PlanTraceEditor } from '@spacecraft/planner/floorplan';
import { PLAN_RULES, ProjectsApi, hasPhotoConsent, planFileProblem } from '@spacecraft/projects/state';
import { ApiError, AuthService, UploadsInProgress } from '@spacecraft/shared/data-access';
import type { FloorPlanResponse, RoomResponse } from '@spacecraft/shared/models';
import { Alert, Button, ConfirmDialog } from '@spacecraft/shared/ui';
import { PhotoConsent } from './photo-consent';

/**
 * Tracing a floor plan into a house's rooms (PLAN 19.3, ADR-138). `/app/projects/{id}/plans/new` uploads a plan or
 * picks one uploaded before; `/app/projects/{id}/plans/{planId}` traces it.
 */
@Component({
  selector: 'sc-plan-trace-page',
  imports: [DatePipe, RouterLink, Alert, Button, ConfirmDialog, PhotoConsent, PlanTraceEditor],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './workspace-page.scss',
  styles: `
    .drop {
      display: grid;
      place-items: center;
      gap: var(--sc-space-2);
      padding: var(--sc-space-8, 3rem) var(--sc-space-4);
      border: 2px dashed var(--sc-color-border);
      border-radius: var(--sc-radius-lg);
      text-align: center;
    }
    .drop.over {
      border-color: var(--sc-color-accent-strong);
      background: color-mix(in srgb, var(--sc-color-accent) 8%, transparent);
    }
    .plans {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(12rem, 1fr));
      gap: var(--sc-space-3);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .plans li {
      display: grid;
      gap: var(--sc-space-2);
      padding: var(--sc-space-2);
      border: 1px solid var(--sc-color-border);
      border-radius: var(--sc-radius-md);
    }
    .plans img {
      width: 100%;
      aspect-ratio: 4 / 3;
      object-fit: contain;
      background: var(--sc-color-surface-sunken);
      border-radius: var(--sc-radius-sm, 6px);
    }
  `,
  template: `
    <div class="sc-container page">
      <header class="page__header">
        <div class="page__title">
          <p class="sc-eyebrow">Floor plan</p>
          <h1>{{ planId() === 'new' ? 'Trace a floor plan' : 'Trace the rooms' }}</h1>
          <p class="sc-muted">
            {{
              planId() === 'new'
                ? 'Upload a picture of the plan: a photo, a scan or a screenshot. Each room you trace becomes a room of the house.'
                : 'Set the scale, then click round each room. Your tracing is saved as you go.'
            }}
          </p>
        </div>
        <div class="actions">
          <a scButton="ghost" [routerLink]="['/app/projects', id()]">Back to the house</a>
        </div>
      </header>

      @if (error()) {
        <sc-alert tone="danger">{{ error() }}</sc-alert>
      }

      @if (planId() === 'new') {
        <div
          class="drop"
          [class.over]="dragging()"
          (dragover)="$event.preventDefault(); dragging.set(true)"
          (dragleave)="dragging.set(false)"
          (drop)="dropped($event)"
        >
          <p>Drop the plan here, or</p>
          <button scButton type="button" [disabled]="uploading()" (click)="picker.click()">
            {{ uploading() ? 'Uploading…' : 'Choose an image' }}
          </button>
          <input #picker type="file" hidden [accept]="accept" (change)="picked(picker)" />
          <p class="sc-muted">
            JPEG, PNG, WebP or HEIC, up to 15 MB. PDFs can’t be traced yet: save the plan page as an image
            first.
          </p>
        </div>

        @if (plans().length > 0) {
          <h2>Plans you uploaded</h2>
          <ul class="plans">
            @for (plan of plans(); track plan.id) {
              <li>
                <img [src]="api.mediaUrl(plan.thumbnailUrl)" alt="" />
                <span>{{ plan.originalFileName }}</span>
                <small class="sc-muted">
                  {{ plan.uploadedAt | date: 'mediumDate' }}, {{ plan.draft.rooms.length }}
                  {{ plan.draft.rooms.length === 1 ? 'room' : 'rooms' }} traced
                </small>
                <div class="actions">
                  <a scButton [routerLink]="['/app/projects', id(), 'plans', plan.id]">Trace</a>
                  <button scButton="ghost" type="button" (click)="remove(plan)">Delete</button>
                </div>
              </li>
            }
          </ul>
        }
      } @else {
        <sc-plan-trace-editor [planId]="planId()" [askConsent]="askReadConsent" (created)="done($event)" />
      }
    </div>
    <sc-photo-consent #consent />
    <sc-confirm-dialog #confirmDelete heading="Delete this plan?" confirmLabel="Delete plan" tone="danger">
      <p>The image and any tracing not yet made into rooms are deleted. Rooms you already created stay.</p>
    </sc-confirm-dialog>
  `,
})
export class PlanTracePage {
  protected readonly api = inject(ProjectsApi);
  private readonly auth = inject(AuthService);
  private readonly uploads = inject(UploadsInProgress);
  private readonly router = inject(Router);
  private readonly consent = viewChild.required<PhotoConsent>('consent');
  private readonly confirmDelete = viewChild.required<ConfirmDialog>('confirmDelete');
  private readonly editor = viewChild(PlanTraceEditor);
  /** Find rooms reads the plan on our server, which the photo notice covers from version 4 (ADR-156). */
  protected readonly askReadConsent = () => this.consent().ask('read');

  /** Route parameters (component input binding). */
  readonly id = input.required<string>();
  readonly planId = input.required<string>();

  protected readonly accept = PLAN_RULES.accept;
  protected readonly plans = signal<FloorPlanResponse[]>([]);
  protected readonly uploading = signal(false);
  protected readonly dragging = signal(false);
  protected readonly error = signal<string | null>(null);

  constructor() {
    effect(() => {
      const projectId = this.id();
      if (this.planId() === 'new') untracked(() => void this.loadPlans(projectId));
    });
  }

  /** Saves the tracing before the page is left (the route's canDeactivate). */
  async canLeave(): Promise<boolean> {
    await this.editor()?.flush();
    return true;
  }

  hasUnsavedChanges(): boolean {
    return this.uploading() || (this.editor()?.hasUnsavedChanges() ?? false);
  }

  protected picked(picker: HTMLInputElement): void {
    const file = picker.files?.[0];
    picker.value = '';
    if (file) void this.upload(file);
  }

  protected dropped(event: DragEvent): void {
    event.preventDefault();
    this.dragging.set(false);
    const file = event.dataTransfer?.files?.[0];
    if (file) void this.upload(file);
  }

  protected async remove(plan: FloorPlanResponse): Promise<void> {
    if (!(await this.confirmDelete().ask())) return;
    try {
      await this.api.deleteFloorPlan(plan.id);
      this.plans.update((list) => list.filter((p) => p.id !== plan.id));
    } catch (e) {
      this.error.set(ApiError.from(e).userMessage);
    }
  }

  protected async done(rooms: RoomResponse[]): Promise<void> {
    await this.router.navigate(['/app/projects', this.id()], {
      state: {
        notice:
          rooms.length === 1
            ? `“${rooms[0].name}” was created from the plan.`
            : `${rooms.length} rooms were created from the plan.`,
      },
    });
  }

  private async loadPlans(projectId: string): Promise<void> {
    try {
      this.plans.set(await this.api.listFloorPlans(projectId));
    } catch (e) {
      this.error.set(ApiError.from(e).userMessage);
    }
  }

  /** Consent first: nothing is sent until the person has agreed to the current photo notice, which covers plans. */
  private async upload(file: File): Promise<void> {
    this.error.set(null);
    const problem = planFileProblem(file);
    if (problem) {
      this.error.set(problem);
      return;
    }
    if (this.plans().length >= PLAN_RULES.maxPlansPerProject) {
      this.error.set(
        `A project can have up to ${PLAN_RULES.maxPlansPerProject} plans. Delete one to add another.`,
      );
      return;
    }
    if (!hasPhotoConsent(this.auth.user()) && !(await this.consent().ask('plan'))) return;
    this.uploading.set(true);
    const uploaded = this.uploads.begin();
    try {
      const plan = await this.api.uploadFloorPlan(this.id(), file, file.name);
      await this.router.navigate(['/app/projects', this.id(), 'plans', plan.id], { replaceUrl: true });
    } catch (e) {
      const error = ApiError.from(e);
      if (error.code === 'photo_consent_required' && (await this.consent().ask('plan'))) {
        this.uploading.set(false);
        return this.upload(file);
      }
      this.error.set(error.userMessage);
    } finally {
      uploaded();
      this.uploading.set(false);
    }
  }
}
