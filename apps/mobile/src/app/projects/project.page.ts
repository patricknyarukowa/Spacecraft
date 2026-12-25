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
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import {
  ActionSheetController,
  AlertController,
  IonBackButton,
  IonButton,
  IonButtons,
  IonContent,
  IonHeader,
  IonIcon,
  IonInput,
  IonItem,
  IonLabel,
  IonList,
  IonListHeader,
  IonModal,
  IonSelect,
  IonSelectOption,
  IonThumbnail,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { ProjectDetailStore, ProjectsApi, floorLabel } from '@spacecraft/projects/state';
import { ApiError } from '@spacecraft/shared/data-access';
import type { RoomResponse } from '@spacecraft/shared/models';
import { Alert, controlError } from '@spacecraft/shared/ui';
import { addIcons } from 'ionicons';
import { add, ellipsisVertical, homeOutline } from 'ionicons/icons';
import { RoomDesignsSection } from './room-designs.section';

const FLOOR_OPTIONS = [-2, -1, 0, 1, 2, 3, 4, 5].map((level) => ({ level, label: floorLabel(level) }));

/** A project's rooms by floor. Room actions live in an action sheet so every one is a labelled button. */
@Component({
  selector: 'sc-project-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    IonHeader,
    IonToolbar,
    IonButtons,
    IonBackButton,
    IonButton,
    IonTitle,
    IonContent,
    IonIcon,
    IonInput,
    IonItem,
    IonLabel,
    RoomDesignsSection,
    IonList,
    IonListHeader,
    IonModal,
    IonSelect,
    IonSelectOption,
    IonThumbnail,
    Alert,
  ],
  providers: [ProjectDetailStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './projects.page.scss',
  template: `
    <ion-header class="ion-no-border">
      <ion-toolbar>
        <ion-buttons slot="start"><ion-back-button defaultHref="/" /></ion-buttons>
        <ion-title>{{ store.project()?.name ?? 'Project' }}</ion-title>
        @if (store.project()) {
          <ion-buttons slot="end">
            <ion-button aria-label="Project actions" (click)="projectActions()">
              <ion-icon slot="icon-only" name="ellipsis-vertical" aria-hidden="true" />
            </ion-button>
          </ion-buttons>
        }
      </ion-toolbar>
    </ion-header>

    <ion-content class="ion-padding">
      @if (store.notFound()) {
        <div class="empty">
          <h1>Project not found</h1>
          <p>It may have been deleted, or the link is wrong.</p>
          <ion-button routerLink="/" fill="outline">Back to your projects</ion-button>
        </div>
      } @else if (store.project(); as project) {
        @if (notice(); as notice) {
          <sc-alert tone="success">{{ notice }}</sc-alert>
        }
        @if (store.error(); as error) {
          <sc-alert tone="danger">{{ error }}</sc-alert>
        }
        <header class="page-intro">
          <p class="eyebrow">{{ project.type === 'house' ? 'House' : 'Single room' }}</p>
          <h1>{{ project.name }}</h1>
          @if (project.description) {
            <p class="muted description">{{ project.description }}</p>
          }
        </header>

        @if (project.type === 'house' && store.rooms().length > 0) {
          <ion-button
            expand="block"
            data-testid="open-house"
            [routerLink]="['/projects', project.id, 'house']"
          >
            <ion-icon slot="start" name="home-outline" aria-hidden="true" /> Open house
          </ion-button>
        }

        @for (floor of store.floors(); track floor.level) {
          <ion-list lines="full" [attr.aria-label]="floor.label">
            @if (project.type === 'house') {
              <ion-list-header
                ><ion-label>{{ floor.label }}</ion-label></ion-list-header
              >
            }
            @for (room of floor.rooms; track room.id; let first = $first; let last = $last) {
              <ion-item>
                <ion-thumbnail slot="start" class="room-thumb" aria-hidden="true">
                  @if (thumbnail(room); as src) {
                    <img
                      [src]="src"
                      alt=""
                      loading="lazy"
                      decoding="async"
                      (error)="thumbnailFailed(room.id)"
                    />
                  }
                </ion-thumbnail>
                <ion-label>
                  <h2>
                    <a
                      class="room-link"
                      [routerLink]="editorLink(room)"
                      [queryParams]="project.type === 'house' ? { room: room.id } : null"
                      >{{ room.name }}</a
                    >
                  </h2>
                  <p>
                    {{ room.photoCount }} {{ room.photoCount === 1 ? 'photo' : 'photos' }} ·
                    {{ room.designCount }} {{ room.designCount === 1 ? 'design' : 'designs' }}
                  </p>
                </ion-label>
                <ion-button
                  slot="end"
                  fill="clear"
                  [attr.aria-label]="'Actions for ' + room.name"
                  (click)="roomActions(room, first, last)"
                >
                  <ion-icon slot="icon-only" name="ellipsis-vertical" aria-hidden="true" />
                </ion-button>
              </ion-item>
            }
          </ion-list>
        } @empty {
          <div class="empty">
            <h2>Add your first room</h2>
            <p>Add each room of the house, then photograph it.</p>
          </div>
        }

        <!-- A single room's designs; a house's versions are in its editor. -->
        @if (project.type === 'room' && store.rooms()[0]; as only) {
          <sc-room-designs [room]="only" />
        }

        @if (store.canAddRoom()) {
          <ion-button expand="block" (click)="addRoom()">
            <ion-icon slot="start" name="add" aria-hidden="true" /> Add room
          </ion-button>
        }
      } @else if (store.error(); as error) {
        <sc-alert tone="danger">{{ error }}</sc-alert>
        <ion-button fill="outline" (click)="store.load(id())">Try again</ion-button>
      } @else {
        <p class="muted" role="status">Loading project…</p>
      }

      <ion-modal [isOpen]="roomSheet()" (didDismiss)="closeRoom()">
        <ng-template>
          <ion-header>
            <ion-toolbar>
              <ion-buttons slot="start"><ion-button (click)="closeRoom()">Cancel</ion-button></ion-buttons>
              <ion-title>{{ editing() ? 'Rename room' : 'Add room' }}</ion-title>
            </ion-toolbar>
          </ion-header>
          <ion-content class="ion-padding">
            <form [formGroup]="roomForm" (ngSubmit)="saveRoom()" novalidate class="sheet">
              @if (formError()) {
                <sc-alert tone="danger">{{ formError() }}</sc-alert>
              }
              <ion-input
                label="Name"
                labelPlacement="stacked"
                fill="outline"
                formControlName="name"
                [maxlength]="100"
                [errorText]="err() ?? ''"
                [class.ion-invalid]="!!err()"
                [class.ion-touched]="!!err()"
              />
              @if (store.project()?.type === 'house') {
                <ion-select
                  label="Floor"
                  labelPlacement="stacked"
                  fill="outline"
                  formControlName="floorLevel"
                >
                  @for (option of floorOptions; track option.level) {
                    <ion-select-option [value]="option.level">{{ option.label }}</ion-select-option>
                  }
                </ion-select>
              }
              @if (!editing()) {
                <ion-select
                  label="Start from"
                  labelPlacement="stacked"
                  fill="outline"
                  formControlName="templateId"
                >
                  <ion-select-option value="">A plain 3 × 4 m room</ion-select-option>
                  @for (template of store.templates() ?? []; track template.id) {
                    <ion-select-option [value]="template.id">{{ template.name }}</ion-select-option>
                  }
                </ion-select>
              }
              <ion-button type="submit" expand="block" [disabled]="busy()">
                {{ busy() ? 'Saving…' : editing() ? 'Save' : 'Add room' }}
              </ion-button>
            </form>
          </ion-content>
        </ng-template>
      </ion-modal>
    </ion-content>
  `,
})
export class ProjectPage {
  /** Route parameter (component input binding). */
  readonly id = input.required<string>();

  protected readonly store = inject(ProjectDetailStore);
  private readonly api = inject(ProjectsApi);
  private readonly router = inject(Router);
  private readonly designs = viewChild(RoomDesignsSection);
  private readonly brokenThumbnails = signal<ReadonlySet<string>>(new Set());
  private readonly actionSheets = inject(ActionSheetController);
  private readonly alerts = inject(AlertController);

  protected readonly floorOptions = FLOOR_OPTIONS;

  protected readonly roomSheet = signal(false);
  /** A message passed with the navigation here, such as rooms just created from a floor plan. */
  protected readonly notice = signal<string | null>(null);
  protected readonly editing = signal<RoomResponse | null>(null);
  protected readonly busy = signal(false);
  protected readonly submitted = signal(false);
  protected readonly formError = signal<string | null>(null);

  protected readonly roomForm = new FormGroup({
    name: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(100)],
    }),
    floorLevel: new FormControl(0, { nonNullable: true }),
    templateId: new FormControl('', { nonNullable: true }),
  });

  constructor() {
    addIcons({ add, ellipsisVertical, homeOutline });
    effect(() => {
      const id = this.id();
      untracked(() => void this.store.load(id));
    });
  }

  /** Room counts and photos change on the room page; refresh when coming back to this one. */
  ionViewWillEnter(): void {
    // Back from the planner: a new design or its image.
    void this.designs()?.reload();
    const state = (this.router.currentNavigation()?.extras.state ?? history.state) as {
      notice?: unknown;
    } | null;
    this.notice.set(typeof state?.notice === 'string' ? state.notice : null);
    if (this.store.project()) void this.store.load(this.id());
  }

  protected err(): string | null {
    return controlError(this.roomForm.controls.name, this.submitted());
  }

  protected async projectActions(): Promise<void> {
    const sheet = await this.actionSheets.create({
      header: this.store.project()?.name,
      buttons: [
        { text: 'Delete project', role: 'destructive', data: 'delete' },
        { text: 'Cancel', role: 'cancel' },
      ],
    });
    await sheet.present();
    const { data } = await sheet.onDidDismiss<string>();
    if (data === 'delete') await this.deleteProject();
  }

  /** An existing room opens in its editor: the house, or the single room's current design (ADR-159). */
  protected editorLink(room: RoomResponse): string[] {
    if (this.store.project()?.type === 'house') return ['/projects', room.projectId, 'house'];
    return room.currentDesignId ? ['/designs', room.currentDesignId] : ['/rooms', room.id];
  }

  /** The room's latest design render, else its latest photo. */
  protected thumbnail(room: RoomResponse): string | null {
    return this.brokenThumbnails().has(room.id) ? null : this.api.mediaUrl(room.coverThumbnailUrl);
  }

  protected thumbnailFailed(id: string): void {
    this.brokenThumbnails.update((set) => new Set(set).add(id));
  }

  protected async roomActions(room: RoomResponse, first: boolean, last: boolean): Promise<void> {
    const house = this.store.project()?.type === 'house';
    const buttons = [
      { text: 'Photos', data: 'open' },
      { text: 'Rename', data: 'rename' },
      ...(house && !first ? [{ text: 'Move up', data: 'up' }] : []),
      ...(house && !last ? [{ text: 'Move down', data: 'down' }] : []),
      ...(house ? [{ text: 'Delete room', role: 'destructive', data: 'delete' }] : []),
      { text: 'Cancel', role: 'cancel' },
    ];
    const sheet = await this.actionSheets.create({ header: room.name, buttons });
    await sheet.present();
    const { data } = await sheet.onDidDismiss<string>();
    switch (data) {
      case 'open':
        await this.router.navigate(['/rooms', room.id, 'photos']);
        break;
      case 'rename':
        this.openRoom(room);
        break;
      case 'up':
        await this.store.moveRoom(room.id, -1);
        break;
      case 'down':
        await this.store.moveRoom(room.id, 1);
        break;
      case 'delete':
        await this.deleteRoom(room);
        break;
    }
  }

  /** A house offers the three ways to add a room (PLAN 19.1); a single-room project goes straight to the form. */
  protected async addRoom(): Promise<void> {
    if (this.store.project()?.type !== 'house') {
      this.openRoom(null);
      return;
    }
    const sheet = await this.actionSheets.create({
      header: 'Add a room',
      buttons: [
        { text: 'Start from scratch', data: 'scratch' },
        { text: 'Room wizard', data: 'wizard' },
        { text: 'Trace a floor plan', data: 'trace' },
        { text: 'Cancel', role: 'cancel' },
      ],
    });
    await sheet.present();
    const { data } = await sheet.onDidDismiss<string>();
    if (data === 'scratch') this.openRoom(null);
    else if (data === 'wizard') await this.router.navigate(['/projects', this.id(), 'wizard']);
    else if (data === 'trace') await this.router.navigate(['/projects', this.id(), 'plans', 'new']);
  }

  protected openRoom(room: RoomResponse | null): void {
    this.editing.set(room);
    this.submitted.set(false);
    this.formError.set(null);
    this.roomForm.reset({ name: room?.name ?? '', floorLevel: room?.floorLevel ?? 0, templateId: '' });
    this.roomSheet.set(true);
    if (!room) void this.store.loadTemplates();
  }

  protected closeRoom(): void {
    this.roomSheet.set(false);
  }

  protected async saveRoom(): Promise<void> {
    this.submitted.set(true);
    if (this.roomForm.invalid) return;
    const { name, floorLevel, templateId } = this.roomForm.getRawValue();
    const editing = this.editing();
    this.busy.set(true);
    this.formError.set(null);
    try {
      if (editing) {
        await this.store.updateRoom(editing.id, { name: name.trim(), floorLevel });
      } else {
        // The first room is still part of making the project: next, how to start on it (ADR-159).
        const first = this.store.rooms().length === 0;
        const room = await this.store.createRoom({
          name: name.trim(),
          floorLevel,
          templateId: templateId || null,
        });
        if (first) {
          this.closeRoom();
          await this.router.navigate(['/rooms', room.id]);
          return;
        }
      }
      this.closeRoom();
    } catch (e) {
      const apiError = ApiError.from(e);
      const nameError = apiError.fieldError('name');
      if (nameError) {
        this.roomForm.controls.name.setErrors({ server: nameError });
      } else {
        this.formError.set(apiError.userMessage);
      }
    } finally {
      this.busy.set(false);
    }
  }

  private async confirm(header: string, message: string, confirmText: string): Promise<boolean> {
    const alert = await this.alerts.create({
      header,
      message,
      buttons: [
        { text: 'Cancel', role: 'cancel' },
        { text: confirmText, role: 'destructive' },
      ],
    });
    await alert.present();
    const { role } = await alert.onDidDismiss();
    return role === 'destructive';
  }

  private async deleteRoom(room: RoomResponse): Promise<void> {
    if (
      await this.confirm(
        'Delete this room?',
        `“${room.name}” and all its photos are deleted permanently.`,
        'Delete',
      )
    ) {
      await this.store.deleteRoom(room.id);
    }
  }

  private async deleteProject(): Promise<void> {
    const project = this.store.project();
    if (!project) return;
    const ok = await this.confirm(
      'Delete this project?',
      'It moves to recently deleted. You can restore it for 30 days, then it and its photos are erased.',
      'Delete',
    );
    if (ok && (await this.store.deleteProject())) {
      await this.router.navigate(['/'], {
        replaceUrl: true,
        state: { notice: `“${project.name}” moved to recently deleted.` },
      });
    }
  }
}
