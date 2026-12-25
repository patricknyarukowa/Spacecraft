import {
  ChangeDetectionStrategy,
  Component,
  OnDestroy,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import {
  ActionSheetController,
  IonButton,
  IonButtons,
  IonContent,
  IonFab,
  IonFabButton,
  IonHeader,
  IonIcon,
  IonInput,
  IonItem,
  IonLabel,
  IonList,
  IonModal,
  IonNote,
  IonSearchbar,
  IonSegment,
  IonSegmentButton,
  IonSelect,
  IonSelectOption,
  IonTextarea,
  IonThumbnail,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { ProjectsApi, ProjectsStore } from '@spacecraft/projects/state';
import { ApiError, AuthService, HealthService, type ApiHealth } from '@spacecraft/shared/data-access';
import type { ProjectResponse, ProjectType, RoomTemplateResponse } from '@spacecraft/shared/models';
import { Alert, Pagination, StatusBadge, controlError, type StatusTone } from '@spacecraft/shared/ui';
import { addIcons } from 'ionicons';
import { add, cubeOutline, homeOutline } from 'ionicons/icons';
import { PrivacyUpdate } from '../auth/privacy-update';

const LABEL: Record<ApiHealth, string> = {
  unknown: 'Checking service…',
  online: 'All systems normal',
  degraded: 'Service degraded',
  offline: 'Service unreachable',
};

const TONE: Record<ApiHealth, StatusTone> = {
  unknown: 'neutral',
  online: 'success',
  degraded: 'warning',
  offline: 'danger',
};

/** Signed-in home: the person's projects, a "recently deleted" view and a new-project sheet. */
@Component({
  selector: 'sc-home',
  imports: [
    PrivacyUpdate,
    ReactiveFormsModule,
    RouterLink,
    IonButtons,
    IonButton,
    IonHeader,
    IonToolbar,
    IonTitle,
    IonContent,
    IonFab,
    IonFabButton,
    IonIcon,
    IonInput,
    IonItem,
    IonLabel,
    IonList,
    IonModal,
    IonNote,
    IonSearchbar,
    IonSegment,
    IonSegmentButton,
    IonSelect,
    IonSelectOption,
    IonTextarea,
    IonThumbnail,
    Alert,
    Pagination,
    StatusBadge,
  ],
  providers: [ProjectsStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './home.page.scss',
  template: `
    <ion-header class="ion-no-border">
      <ion-toolbar>
        <ion-title>Spacecraft</ion-title>
        <ion-buttons slot="end">
          <ion-button routerLink="/account">Account</ion-button>
        </ion-buttons>
      </ion-toolbar>
    </ion-header>

    <ion-content class="ion-padding">
      <section class="intro">
        <p class="eyebrow">Hello, {{ firstName() }}</p>
        <h1>See a space before you change it.</h1>
      </section>
      <sc-privacy-update />

      @if (notice()) {
        <sc-alert tone="success">{{ notice() }}</sc-alert>
      }
      @if (store.actionError() || store.error(); as error) {
        <sc-alert tone="danger">{{ error }}</sc-alert>
      }

      <ion-segment
        [value]="deletedView() ? 'deleted' : 'projects'"
        (ionChange)="showDeleted($event.detail.value === 'deleted')"
      >
        <ion-segment-button value="projects"><ion-label>Projects</ion-label></ion-segment-button>
        <ion-segment-button value="deleted"><ion-label>Recently deleted</ion-label></ion-segment-button>
      </ion-segment>

      @if (!deletedView()) {
        <ion-searchbar
          placeholder="Search projects"
          [debounce]="300"
          maxlength="100"
          (ionInput)="search($event.detail.value ?? '')"
        />
      } @else {
        <p class="hint">Deleted projects can be restored for 30 days, then they are erased.</p>
      }

      @if (store.loading() && !store.loaded()) {
        <p class="hint" role="status">Loading projects…</p>
      } @else if (store.items().length === 0) {
        <div class="empty">
          @if (deletedView()) {
            <h2>Nothing here</h2>
          } @else if (store.query().search) {
            <h2>No projects match</h2>
          } @else {
            <h2>Start your first project</h2>
            <p>A project is a single room or a whole house. Add photos of each room, then redesign it.</p>
            <ion-button (click)="openCreate()">New project</ion-button>
          }
        </div>
      } @else {
        <ion-list lines="full" aria-label="Projects">
          @for (project of store.items(); track project.id) {
            @if (deletedView()) {
              <ion-item>
                <ion-label>
                  <h2>{{ project.name }}</h2>
                  <p>{{ summary(project) }}</p>
                </ion-label>
                <ion-button slot="end" fill="outline" size="small" (click)="restore(project)"
                  >Restore</ion-button
                >
              </ion-item>
            } @else {
              <ion-item [routerLink]="['/projects', project.id]" detail="true">
                <ion-thumbnail slot="start">
                  @if (thumbnail(project); as src) {
                    <img [src]="src" alt="" (error)="thumbnailFailed(project.id)" />
                  } @else {
                    <ion-icon
                      [name]="project.type === 'house' ? 'home-outline' : 'cube-outline'"
                      aria-hidden="true"
                    />
                  }
                </ion-thumbnail>
                <ion-label>
                  <h2>{{ project.name }}</h2>
                  <p>{{ summary(project) }}</p>
                </ion-label>
              </ion-item>
            }
          }
        </ion-list>
        <sc-pagination
          [page]="store.page()"
          [pageSize]="store.pageSize()"
          [total]="store.total()"
          label="Project pages"
          (pageChange)="store.goToPage($event)"
        />
      }

      <footer class="status">
        <sc-status-badge [tone]="tone[health.status()]" role="status" aria-live="polite">
          {{ label[health.status()] }}
        </sc-status-badge>
      </footer>

      @if (!deletedView()) {
        <ion-fab slot="fixed" vertical="bottom" horizontal="end">
          <ion-fab-button aria-label="New project" (click)="openCreate()">
            <ion-icon name="add" aria-hidden="true" />
          </ion-fab-button>
        </ion-fab>
      }

      <ion-modal [isOpen]="creating()" (didDismiss)="closeCreate()">
        <ng-template>
          <ion-header>
            <ion-toolbar>
              <ion-buttons slot="start"><ion-button (click)="closeCreate()">Cancel</ion-button></ion-buttons>
              <ion-title>{{ startWith() === 'trace' ? 'New house from a plan' : 'New project' }}</ion-title>
            </ion-toolbar>
          </ion-header>
          <ion-content class="ion-padding">
            <form [formGroup]="form" (ngSubmit)="create()" novalidate class="sheet">
              @if (createError()) {
                <sc-alert tone="danger">{{ createError() }}</sc-alert>
              }
              <ion-input
                label="Name"
                labelPlacement="stacked"
                fill="outline"
                formControlName="name"
                [maxlength]="100"
                [errorText]="err(form.controls.name) ?? ''"
                [class.ion-invalid]="!!err(form.controls.name)"
                [class.ion-touched]="!!err(form.controls.name)"
              />
              @if (startWith() === 'trace') {
                <p class="muted">
                  Name the house, then add a picture of its floor plan. Each room you trace becomes a room of
                  the house.
                </p>
              } @else {
                <ion-segment formControlName="type" aria-label="Project type">
                  <ion-segment-button value="room"><ion-label>Single room</ion-label></ion-segment-button>
                  <ion-segment-button value="house"><ion-label>House</ion-label></ion-segment-button>
                </ion-segment>
              }
              @if (startWith() === 'trace' || form.controls.type.value === 'house') {
                <p class="muted" id="ground-label">
                  Ground: flat suits most plots; sloped is for hills, mountains or rocky ground. You can
                  change it later.
                </p>
                <ion-segment formControlName="ground" aria-labelledby="ground-label">
                  <ion-segment-button value="flat"><ion-label>Flat</ion-label></ion-segment-button>
                  <ion-segment-button value="sloped" data-testid="ground-sloped">
                    <ion-label>Sloped</ion-label>
                  </ion-segment-button>
                </ion-segment>
              }
              @if (startWith() === 'scratch' && form.controls.type.value === 'room') {
                <ion-select
                  label="Start from"
                  labelPlacement="stacked"
                  fill="outline"
                  formControlName="templateId"
                >
                  <ion-select-option value="">A plain 3 × 4 m room</ion-select-option>
                  @for (template of templates(); track template.id) {
                    <ion-select-option [value]="template.id">{{ template.name }}</ion-select-option>
                  }
                </ion-select>
              }
              <ion-textarea
                label="Description (optional)"
                labelPlacement="stacked"
                fill="outline"
                formControlName="description"
                [maxlength]="1000"
                [autoGrow]="true"
              />
              <ion-button type="submit" expand="block" [disabled]="busy()">
                {{ busy() ? 'Creating…' : startWith() === 'trace' ? 'Next: add the plan' : 'Create project' }}
              </ion-button>
              @if (startWith() === 'scratch') {
                <ion-note>You can add rooms and photos next.</ion-note>
              }
            </form>
          </ion-content>
        </ng-template>
      </ion-modal>
    </ion-content>
  `,
})
export class HomePage implements OnInit, OnDestroy {
  protected readonly health = inject(HealthService);
  protected readonly store = inject(ProjectsStore);
  private readonly api = inject(ProjectsApi);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly actionSheets = inject(ActionSheetController);
  protected readonly label = LABEL;
  protected readonly tone = TONE;

  protected readonly notice = signal<string | null>(null);
  protected readonly deletedView = computed(() => this.store.query().deleted === true);
  protected readonly creating = signal(false);
  /** How the project starts (PLAN 19.1): the form for scratch, a name only for a traced house. */
  protected readonly startWith = signal<'scratch' | 'trace'>('scratch');
  protected readonly busy = signal(false);
  protected readonly submitted = signal(false);
  protected readonly createError = signal<string | null>(null);
  protected readonly templates = signal<readonly RoomTemplateResponse[]>([]);
  private readonly brokenThumbnails = signal<ReadonlySet<string>>(new Set());
  private entered = false;

  protected readonly form = new FormGroup({
    name: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(100)],
    }),
    type: new FormControl<ProjectType>('room', { nonNullable: true }),
    /** A house's ground (PLAN section 21.3): flat unless chosen. */
    ground: new FormControl<'flat' | 'sloped'>('flat', { nonNullable: true }),
    templateId: new FormControl('', { nonNullable: true }),
    description: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(1000)] }),
  });

  constructor() {
    addIcons({ add, cubeOutline, homeOutline });
  }

  protected firstName(): string {
    return this.auth.user()?.displayName.split(' ')[0] ?? 'there';
  }

  ngOnInit(): void {
    this.health.start(60_000);
    void this.store.load();
  }

  /** Ionic keeps this page alive under pushed pages, so refresh the list (and pick up any notice) on return. */
  ionViewWillEnter(): void {
    const state = (this.router.currentNavigation()?.extras.state ?? history.state) as {
      notice?: unknown;
    } | null;
    this.notice.set(typeof state?.notice === 'string' ? state.notice : null);
    if (this.entered) void this.store.load();
    this.entered = true;
  }

  ngOnDestroy(): void {
    this.health.stop();
  }

  protected search(value: string): void {
    void this.store.setQuery({ search: value.trim() || null });
  }

  protected showDeleted(deleted: boolean): void {
    this.notice.set(null);
    void this.store.setQuery({ deleted, search: null });
  }

  protected async restore(project: ProjectResponse): Promise<void> {
    if (await this.store.restore(project.id)) {
      this.notice.set(`“${project.name}” has been restored.`);
    }
  }

  protected summary(project: ProjectResponse): string {
    const rooms =
      project.type === 'house' ? `${project.roomCount} ${project.roomCount === 1 ? 'room' : 'rooms'} · ` : '';
    return `${project.type === 'house' ? 'House' : 'Single room'} · ${rooms}${project.photoCount} ${project.photoCount === 1 ? 'photo' : 'photos'}`;
  }

  protected thumbnail(project: ProjectResponse): string | null {
    return this.brokenThumbnails().has(project.id) ? null : this.api.mediaUrl(project.coverThumbnailUrl);
  }

  protected thumbnailFailed(id: string): void {
    this.brokenThumbnails.update((set) => new Set(set).add(id));
  }

  protected err(control: FormControl<string>): string | null {
    return controlError(control, this.submitted());
  }

  /** New project offers the three ways to start (PLAN 19.1). */
  protected async openCreate(): Promise<void> {
    const sheet = await this.actionSheets.create({
      header: 'How do you want to start?',
      buttons: [
        { text: 'Start from scratch', data: 'scratch' },
        { text: 'Room wizard', data: 'wizard' },
        { text: 'Trace a floor plan', data: 'trace' },
        { text: 'Cancel', role: 'cancel' },
      ],
    });
    await sheet.present();
    const { data } = await sheet.onDidDismiss<string>();
    if (data === 'wizard') {
      await this.router.navigate(['/new', 'wizard']);
    } else if (data === 'scratch' || data === 'trace') {
      this.startWith.set(data);
      await this.openForm();
    }
  }

  private async openForm(): Promise<void> {
    this.creating.set(true);
    if (this.templates().length === 0) {
      try {
        this.templates.set(await this.api.listTemplates());
      } catch {
        // The plain room is always available.
      }
    }
  }

  protected closeCreate(): void {
    this.creating.set(false);
    this.form.reset();
    this.submitted.set(false);
    this.createError.set(null);
  }

  /** Where a new project goes next: tracing, its one room's first step, or its list of rooms (ADR-159). */
  private async afterCreate(project: ProjectResponse, tracing: boolean): Promise<string[]> {
    if (tracing) return ['/projects', project.id, 'plans', 'new'];
    if (project.type === 'room') {
      try {
        const [room] = await this.api.listRooms(project.id);
        if (room) return ['/rooms', room.id];
      } catch {
        // The project page lists it, and can be tried again.
      }
    }
    return ['/projects', project.id];
  }

  protected async create(): Promise<void> {
    this.submitted.set(true);
    this.createError.set(null);
    if (this.form.invalid) return;
    const { name, templateId, description, ground } = this.form.getRawValue();
    const tracing = this.startWith() === 'trace';
    const type: ProjectType = tracing ? 'house' : this.form.controls.type.value;
    this.busy.set(true);
    try {
      const project = await this.store.create({
        name: name.trim(),
        type,
        description: description.trim() || null,
        templateId: type === 'room' && templateId ? templateId : null,
        ground: type === 'house' ? ground : null,
      });
      this.closeCreate();
      await this.router.navigate(await this.afterCreate(project, tracing));
    } catch (e) {
      const apiError = ApiError.from(e);
      const nameError = apiError.fieldError('name');
      if (nameError) {
        this.form.controls.name.setErrors({ server: nameError });
      } else {
        this.createError.set(apiError.userMessage);
      }
    } finally {
      this.busy.set(false);
    }
  }
}
