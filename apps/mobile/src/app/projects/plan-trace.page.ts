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
import { Router } from '@angular/router';
import {
  AlertController,
  IonBackButton,
  IonButton,
  IonButtons,
  IonContent,
  IonHeader,
  IonItem,
  IonLabel,
  IonList,
  IonNote,
  IonThumbnail,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { PlanTraceEditor } from '@spacecraft/planner/floorplan';
import { PLAN_RULES, ProjectsApi, hasPhotoConsent, planFileProblem } from '@spacecraft/projects/state';
import { ApiError, AuthService } from '@spacecraft/shared/data-access';
import type { FloorPlanResponse, RoomResponse } from '@spacecraft/shared/models';
import { Alert } from '@spacecraft/shared/ui';
import { PhotoCapture } from './photo-capture';
import { PhotoConsentSheet } from './photo-consent.sheet';

/**
 * Tracing a floor plan (PLAN 19.3, ADR-138) on Android: `projects/:id/plans/new` photographs a paper plan or picks
 * an image (or carries on with one added before); `projects/:id/plans/:planId` traces it with the shared editor,
 * where a pinch zooms and a magnifier shows what is under the finger.
 */
@Component({
  selector: 'sc-plan-trace-page',
  imports: [
    DatePipe,
    IonHeader,
    IonToolbar,
    IonButtons,
    IonBackButton,
    IonButton,
    IonTitle,
    IonContent,
    IonList,
    IonItem,
    IonLabel,
    IonNote,
    IonThumbnail,
    Alert,
    PhotoConsentSheet,
    PlanTraceEditor,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './projects.page.scss',
  styles: `
    .add {
      display: grid;
      gap: var(--sc-space-3);
      margin-block-end: var(--sc-space-5);
    }
    .add p {
      margin: 0;
    }
  `,
  template: `
    <ion-header class="ion-no-border">
      <ion-toolbar>
        <ion-buttons slot="start">
          <ion-back-button [defaultHref]="'/projects/' + id()" />
        </ion-buttons>
        <ion-title>{{ planId() === 'new' ? 'Add a floor plan' : 'Trace the rooms' }}</ion-title>
      </ion-toolbar>
    </ion-header>
    <ion-content class="ion-padding">
      @if (error()) {
        <sc-alert tone="danger">{{ error() }}</sc-alert>
      }
      @if (planId() === 'new') {
        <div class="add">
          <p class="muted">
            Photograph a paper plan from straight above, or pick a picture or screenshot of one. Each room you
            trace becomes a room of the house. PDFs can’t be traced yet: screenshot the plan page instead.
          </p>
          @if (capture.native) {
            <ion-button expand="block" [disabled]="uploading()" (click)="takePhoto()"
              >Photograph a plan</ion-button
            >
            <ion-button expand="block" fill="outline" [disabled]="uploading()" (click)="choose()">
              Choose a picture
            </ion-button>
          } @else {
            <ion-button expand="block" [disabled]="uploading()" (click)="picker.click()"
              >Choose a picture</ion-button
            >
            <input #picker type="file" hidden [accept]="accept" (change)="picked(picker)" />
          }
          @if (uploading()) {
            <p class="muted" role="status">Uploading the plan…</p>
          }
        </div>
        @if (plans().length > 0) {
          <ion-list>
            @for (plan of plans(); track plan.id) {
              <ion-item [button]="true" [detail]="true" (click)="open(plan)">
                <ion-thumbnail slot="start"
                  ><img [src]="api.mediaUrl(plan.thumbnailUrl)" alt=""
                /></ion-thumbnail>
                <ion-label>
                  <h2>{{ plan.originalFileName }}</h2>
                  <p>
                    {{ plan.uploadedAt | date: 'mediumDate' }}, {{ plan.draft.rooms.length }}
                    {{ plan.draft.rooms.length === 1 ? 'room' : 'rooms' }} traced
                  </p>
                </ion-label>
                <ion-button
                  slot="end"
                  fill="clear"
                  color="danger"
                  [attr.aria-label]="'Delete ' + plan.originalFileName"
                  (click)="$event.stopPropagation(); remove(plan)"
                >
                  Delete
                </ion-button>
              </ion-item>
            }
          </ion-list>
          <ion-note>Tap a plan to carry on tracing it.</ion-note>
        }
      } @else {
        <sc-plan-trace-editor [planId]="planId()" [askConsent]="askReadConsent" (created)="done($event)" />
      }
      <sc-photo-consent-sheet />
    </ion-content>
  `,
})
export class PlanTracePage {
  protected readonly api = inject(ProjectsApi);
  protected readonly capture = inject(PhotoCapture);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly alerts = inject(AlertController);
  private readonly consent = viewChild.required(PhotoConsentSheet);
  private readonly editor = viewChild(PlanTraceEditor);
  /** Find rooms reads the plan on our server, which the photo notice covers from version 4 (ADR-156). */
  protected readonly askReadConsent = () => this.consent().ask('read');

  /** Route parameters (component input binding). */
  readonly id = input.required<string>();
  readonly planId = input.required<string>();

  protected readonly accept = PLAN_RULES.accept;
  protected readonly plans = signal<FloorPlanResponse[]>([]);
  protected readonly uploading = signal(false);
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

  protected async takePhoto(): Promise<void> {
    if (!(await this.consented())) return;
    try {
      const file = await this.capture.takePhoto();
      if (file) await this.upload(file);
    } catch {
      this.error.set('The camera could not be opened.');
    }
  }

  protected async choose(): Promise<void> {
    if (!(await this.consented())) return;
    try {
      const [file] = await this.capture.chooseFromGallery(1);
      if (file) await this.upload(file);
    } catch {
      this.error.set('Your pictures could not be opened.');
    }
  }

  protected async picked(picker: HTMLInputElement): Promise<void> {
    const file = picker.files?.[0];
    picker.value = '';
    if (file && (await this.consented())) await this.upload(file);
  }

  protected async open(plan: FloorPlanResponse): Promise<void> {
    await this.router.navigate(['/projects', this.id(), 'plans', plan.id]);
  }

  protected async remove(plan: FloorPlanResponse): Promise<void> {
    const alert = await this.alerts.create({
      header: 'Delete this plan?',
      message:
        'The image and any tracing not yet made into rooms are deleted. Rooms you already created stay.',
      buttons: [
        { text: 'Cancel', role: 'cancel' },
        { text: 'Delete plan', role: 'destructive' },
      ],
    });
    await alert.present();
    const { role } = await alert.onDidDismiss();
    if (role !== 'destructive') return;
    try {
      await this.api.deleteFloorPlan(plan.id);
      this.plans.update((list) => list.filter((p) => p.id !== plan.id));
    } catch (e) {
      this.error.set(ApiError.from(e).userMessage);
    }
  }

  protected async done(rooms: RoomResponse[]): Promise<void> {
    await this.router.navigate(['/projects', this.id()], {
      replaceUrl: true,
      state: {
        notice:
          rooms.length === 1
            ? `“${rooms[0].name}” was created from the plan.`
            : `${rooms.length} rooms were created from the plan.`,
      },
    });
  }

  /** Consent comes before the camera or picker opens: nothing is taken or sent without it. */
  private async consented(): Promise<boolean> {
    this.error.set(null);
    if (this.plans().length >= PLAN_RULES.maxPlansPerProject) {
      this.error.set(
        `A project can have up to ${PLAN_RULES.maxPlansPerProject} plans. Delete one to add another.`,
      );
      return false;
    }
    return hasPhotoConsent(this.auth.user()) || this.consent().ask('plan');
  }

  private async loadPlans(projectId: string): Promise<void> {
    try {
      this.plans.set(await this.api.listFloorPlans(projectId));
    } catch (e) {
      this.error.set(ApiError.from(e).userMessage);
    }
  }

  private async upload(file: File): Promise<void> {
    const problem = planFileProblem(file);
    if (problem) {
      this.error.set(problem);
      return;
    }
    this.uploading.set(true);
    try {
      const plan = await this.api.uploadFloorPlan(this.id(), file, file.name);
      await this.router.navigate(['/projects', this.id(), 'plans', plan.id], { replaceUrl: true });
    } catch (e) {
      const error = ApiError.from(e);
      if (error.code === 'photo_consent_required' && (await this.consent().ask('plan'))) {
        this.uploading.set(false);
        return this.upload(file);
      }
      this.error.set(error.userMessage);
    } finally {
      this.uploading.set(false);
    }
  }
}
