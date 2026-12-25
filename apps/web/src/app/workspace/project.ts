import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  effect,
  Injector,
  afterNextRender,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import {
  LucideArrowDown,
  LucideArrowUp,
  LucideCamera,
  LucideHouse,
  LucidePencil,
  LucidePlus,
  LucideTrash2,
} from '@lucide/angular';
import { ProjectDetailStore, ProjectsApi, floorLabel } from '@spacecraft/projects/state';
import { ApiError } from '@spacecraft/shared/data-access';
import type { ProjectType, RoomResponse } from '@spacecraft/shared/models';
import { Alert, Button, ConfirmDialog, FormField, Input, controlError } from '@spacecraft/shared/ui';
import { PlanPreview } from '../shared/plan-preview';
import { readNotice } from './projects';
import { RoomDesigns } from './room-designs';
import { StartChoices, type StartChoice } from './start-choices';
import { PROJECTS_STEP, PathBar, type PathStep } from './path-bar';

const FLOOR_OPTIONS = [-2, -1, 0, 1, 2, 3, 4, 5].map((level) => ({ level, label: floorLabel(level) }));

/** One project: its details and its rooms, grouped by floor. */
@Component({
  selector: 'sc-project',
  imports: [
    PathBar,
    ReactiveFormsModule,
    RouterLink,
    Alert,
    Button,
    ConfirmDialog,
    FormField,
    Input,
    StartChoices,
    PlanPreview,
    RoomDesigns,
    LucideArrowDown,
    LucideArrowUp,
    LucideCamera,
    LucideHouse,
    LucidePencil,
    LucidePlus,
    LucideTrash2,
  ],
  providers: [ProjectDetailStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './projects-page.scss',
  template: `
    <sc-path-bar [steps]="path()" />
    <div class="sc-container page">
      @if (store.notFound()) {
        <section class="empty" aria-labelledby="missing-title">
          <h1 id="missing-title">Project not found</h1>
          <p class="sc-muted">It may have been deleted, or the link is wrong.</p>
          <a scButton="secondary" routerLink="/app/projects">Back to your projects</a>
        </section>
      } @else if (store.project(); as project) {
        @if (notice()) {
          <sc-alert tone="success">{{ notice() }}</sc-alert>
        }
        @if (store.error(); as error) {
          <sc-alert tone="danger">{{ error }}</sc-alert>
        }

        <header class="page__header">
          <div class="page__title">
            <p class="sc-eyebrow">{{ project.type === 'house' ? 'House' : 'Single room' }}</p>
            <h1>{{ project.name }}</h1>
            @if (project.description) {
              <p class="sc-muted description">{{ project.description }}</p>
            }
          </div>
          <div class="actions">
            @if (project.type === 'house' && store.rooms().length > 0) {
              <a scButton [routerLink]="['/app/projects', project.id, 'house']" data-testid="open-house">
                <svg lucideHouse aria-hidden="true"></svg> Open house
              </a>
            }
            @if (store.canAddRoom()) {
              <button scButton type="button" (click)="openRoom(null)">
                <svg lucidePlus aria-hidden="true"></svg> Add room
              </button>
            }
            <button scButton="secondary" type="button" (click)="openEdit()">
              <svg lucidePencil aria-hidden="true"></svg> Edit
            </button>
            <button scButton="ghost" type="button" (click)="deleteProject()">
              <svg lucideTrash2 aria-hidden="true"></svg> Delete
            </button>
          </div>
        </header>

        @for (floor of store.floors(); track floor.level) {
          <section class="floor" [attr.aria-labelledby]="'floor-' + floor.level">
            @if (project.type === 'house') {
              <h2 [id]="'floor-' + floor.level">{{ floor.label }}</h2>
            } @else {
              <h2 [id]="'floor-' + floor.level" class="visually-hidden">Room</h2>
            }
            <ul class="grid" [attr.aria-label]="floor.label + ' rooms'">
              @for (room of floor.rooms; track room.id; let first = $first; let last = $last) {
                <li class="tile">
                  <div class="tile__media">
                    @if (thumbnail(room); as src) {
                      <img
                        [src]="src"
                        alt=""
                        loading="lazy"
                        decoding="async"
                        (error)="thumbnailFailed(room.id)"
                      />
                    } @else {
                      <sc-plan-preview [geometry]="room.geometry" />
                    }
                  </div>
                  <div class="tile__body">
                    <h3>
                      <a
                        class="tile__link"
                        [routerLink]="editorLink(room)"
                        [queryParams]="project.type === 'house' ? { room: room.id } : null"
                        >{{ room.name }}</a
                      >
                    </h3>
                    <p class="meta">
                      <span>{{ size(room) }}</span>
                      <span>{{ room.photoCount }} {{ room.photoCount === 1 ? 'photo' : 'photos' }}</span>
                      <span>{{ room.designCount }} {{ room.designCount === 1 ? 'design' : 'designs' }}</span>
                    </p>
                    <div class="tile__actions">
                      @if (project.type === 'house') {
                        <button
                          class="icon-button"
                          type="button"
                          [disabled]="first"
                          [attr.aria-label]="'Move ' + room.name + ' up'"
                          (click)="store.moveRoom(room.id, -1)"
                        >
                          <svg lucideArrowUp aria-hidden="true"></svg>
                        </button>
                        <button
                          class="icon-button"
                          type="button"
                          [disabled]="last"
                          [attr.aria-label]="'Move ' + room.name + ' down'"
                          (click)="store.moveRoom(room.id, 1)"
                        >
                          <svg lucideArrowDown aria-hidden="true"></svg>
                        </button>
                      }
                      <a
                        class="icon-button"
                        [attr.aria-label]="'Photos of ' + room.name"
                        title="Photos"
                        [routerLink]="['/app/rooms', room.id, 'photos']"
                      >
                        <svg lucideCamera aria-hidden="true"></svg>
                      </a>
                      <button
                        class="icon-button"
                        type="button"
                        [attr.aria-label]="'Rename ' + room.name"
                        (click)="openRoom(room)"
                      >
                        <svg lucidePencil aria-hidden="true"></svg>
                      </button>
                      @if (project.type === 'house') {
                        <button
                          class="icon-button"
                          type="button"
                          [attr.aria-label]="'Delete ' + room.name"
                          (click)="deleteRoom(room)"
                        >
                          <svg lucideTrash2 aria-hidden="true"></svg>
                        </button>
                      }
                    </div>
                  </div>
                </li>
              }
            </ul>
          </section>
        } @empty {
          <section class="empty" aria-labelledby="no-rooms">
            <h2 id="no-rooms">Add your first room</h2>
            <p class="sc-muted">Add each room of the house, then photograph it.</p>
            <button scButton type="button" (click)="openRoom(null)">
              <svg lucidePlus aria-hidden="true"></svg> Add room
            </button>
          </section>
        }
        <!-- A single room's designs; a house's versions are in its editor. -->
        @if (project.type === 'room' && store.rooms()[0]; as only) {
          <sc-room-designs [room]="only" />
        }
      } @else if (store.error(); as error) {
        <sc-alert tone="danger">
          {{ error }}
          <button scButton="secondary" size="sm" type="button" (click)="store.load(id())">Try again</button>
        </sc-alert>
      } @else {
        <p class="sc-muted" role="status">Loading project…</p>
      }
    </div>

    <dialog #editDialog class="sc-dialog--wide" aria-labelledby="edit-title" (close)="formError.set(null)">
      <form class="sc-dialog__body sc-form" [formGroup]="editForm" (ngSubmit)="saveProject()" novalidate>
        <h2 id="edit-title">Edit project</h2>
        @if (formError()) {
          <sc-alert tone="danger">{{ formError() }}</sc-alert>
        }
        <sc-form-field label="Name" [error]="error(editForm.controls.name)">
          <input scInput type="text" formControlName="name" maxlength="100" autocomplete="off" />
        </sc-form-field>
        <sc-form-field label="Type" hint="A single-room project can only have one room.">
          <select scInput formControlName="type">
            <option value="house">House</option>
            <option value="room">Single room</option>
          </select>
        </sc-form-field>
        <sc-form-field label="Description" [optional]="true" [error]="error(editForm.controls.description)">
          <textarea scInput formControlName="description" rows="3" maxlength="1000"></textarea>
        </sc-form-field>
        <div class="sc-dialog__actions">
          <button scButton type="submit" [disabled]="busy()">{{ busy() ? 'Saving…' : 'Save' }}</button>
          <button scButton="ghost" type="button" (click)="editDialog.close()">Cancel</button>
        </div>
      </form>
    </dialog>

    <dialog #roomDialog aria-labelledby="room-title" (close)="formError.set(null)">
      @if (!editingRoom() && addWith() === null) {
        <div class="sc-dialog__body sc-form">
          <h2 id="room-title">Add room</h2>
          <sc-start-choices
            label="How do you want to add the room?"
            scratchText="Name it and start from a plain room or a template."
            (chosen)="chooseAdd($event)"
          />
          <div class="sc-dialog__actions">
            <button scButton="ghost" type="button" (click)="roomDialog.close()">Cancel</button>
          </div>
        </div>
      } @else {
        <form class="sc-dialog__body sc-form" [formGroup]="roomForm" (ngSubmit)="saveRoom()" novalidate>
          <h2 id="room-title">{{ editingRoom() ? 'Rename room' : 'Add room' }}</h2>
          @if (formError()) {
            <sc-alert tone="danger">{{ formError() }}</sc-alert>
          }
          <sc-form-field label="Name" [error]="error(roomForm.controls.name)">
            <input scInput type="text" formControlName="name" maxlength="100" autocomplete="off" />
          </sc-form-field>
          @if (store.project()?.type === 'house') {
            <sc-form-field label="Floor">
              <select scInput formControlName="floorLevel">
                @for (option of floorOptions; track option.level) {
                  <option [ngValue]="option.level">{{ option.label }}</option>
                }
              </select>
            </sc-form-field>
          }
          @if (!editingRoom()) {
            <sc-form-field label="Start from" hint="You can change the shape and size later.">
              <select scInput formControlName="templateId">
                <option value="">A plain 3 × 4 m room</option>
                @for (template of store.templates() ?? []; track template.id) {
                  <option [value]="template.id">{{ template.name }}</option>
                }
              </select>
            </sc-form-field>
          }
          <div class="sc-dialog__actions">
            <button scButton type="submit" [disabled]="busy()">
              {{ busy() ? 'Saving…' : editingRoom() ? 'Save' : 'Add room' }}
            </button>
            <button scButton="ghost" type="button" (click)="roomDialog.close()">Cancel</button>
          </div>
        </form>
      }
    </dialog>

    <sc-confirm-dialog
      #confirmProject
      heading="Delete this project?"
      confirmLabel="Delete project"
      tone="danger"
    >
      <p>It moves to recently deleted. You can restore it for 30 days, then it and its photos are erased.</p>
    </sc-confirm-dialog>
    <sc-confirm-dialog #confirmRoom heading="Delete this room?" confirmLabel="Delete room" tone="danger">
      <p>“{{ deletingRoom()?.name }}” and all its photos are deleted permanently. This cannot be undone.</p>
    </sc-confirm-dialog>
  `,
  styles: `
    .description {
      max-width: 48rem;
      white-space: pre-line;
      overflow-wrap: anywhere;
    }
  `,
})
export class Project {
  /** Route parameter (component input binding). */
  readonly id = input.required<string>();

  protected readonly store = inject(ProjectDetailStore);
  protected readonly path = computed<PathStep[]>(() => {
    const project = this.store.project();
    return project ? [PROJECTS_STEP, { kind: 'project', label: project.name }] : [PROJECTS_STEP];
  });
  private readonly api = inject(ProjectsApi);
  private readonly router = inject(Router);
  private readonly editDialog = viewChild.required<ElementRef<HTMLDialogElement>>('editDialog');
  private readonly roomDialog = viewChild.required<ElementRef<HTMLDialogElement>>('roomDialog');
  private readonly injector = inject(Injector);

  /** The chosen button disappears with the choices; keyboard focus moves on to the form's first field. */
  private focusName(): void {
    afterNextRender(
      () =>
        this.roomDialog()
          .nativeElement.querySelector<HTMLInputElement>('input[formcontrolname="name"]')
          ?.focus(),
      { injector: this.injector },
    );
  }
  private readonly confirmProject = viewChild.required<ConfirmDialog>('confirmProject');
  private readonly confirmRoom = viewChild.required<ConfirmDialog>('confirmRoom');

  protected readonly floorOptions = FLOOR_OPTIONS;
  protected readonly notice = signal(readNotice(this.router));
  protected readonly busy = signal(false);
  protected readonly submitted = signal(false);
  protected readonly formError = signal<string | null>(null);
  protected readonly editingRoom = signal<RoomResponse | null>(null);
  protected readonly deletingRoom = signal<RoomResponse | null>(null);
  private readonly brokenThumbnails = signal<ReadonlySet<string>>(new Set());

  protected readonly editForm = new FormGroup({
    name: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(100)],
    }),
    type: new FormControl<ProjectType>('house', { nonNullable: true }),
    description: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(1000)] }),
  });

  protected readonly roomForm = new FormGroup({
    name: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(100)],
    }),
    floorLevel: new FormControl(0, { nonNullable: true }),
    templateId: new FormControl('', { nonNullable: true }),
  });

  constructor() {
    // Only the route id is a dependency: load() reads store signals, which must not re-trigger it.
    effect(() => {
      const id = this.id();
      untracked(() => void this.store.load(id));
    });
  }

  /** An existing room opens in its editor: the house, or the single room's current design (ADR-159). */
  protected editorLink(room: RoomResponse): string[] {
    if (this.store.project()?.type === 'house') return ['/app/projects', room.projectId, 'house'];
    return room.currentDesignId ? ['/app/designs', room.currentDesignId] : ['/app/rooms', room.id];
  }

  protected thumbnail(room: RoomResponse): string | null {
    return this.brokenThumbnails().has(room.id) ? null : this.api.mediaUrl(room.coverThumbnailUrl);
  }

  protected thumbnailFailed(id: string): void {
    this.brokenThumbnails.update((set) => new Set(set).add(id));
  }

  protected size(room: RoomResponse): string {
    const xs = room.geometry.corners.map((c) => c.x);
    const ys = room.geometry.corners.map((c) => c.y);
    if (xs.length === 0) return '';
    const metres = (mm: number) => (mm / 1000).toFixed(1).replace(/\.0$/, '');
    return `${metres(Math.max(...xs) - Math.min(...xs))} × ${metres(Math.max(...ys) - Math.min(...ys))} m`;
  }

  protected error(control: FormControl<string>): string | null {
    return controlError(control, this.submitted());
  }

  protected openEdit(): void {
    const project = this.store.project();
    if (!project) return;
    this.submitted.set(false);
    this.editForm.reset({ name: project.name, type: project.type, description: project.description ?? '' });
    this.editDialog().nativeElement.showModal();
  }

  protected async saveProject(): Promise<void> {
    this.submitted.set(true);
    if (this.editForm.invalid) return;
    const { name, type, description } = this.editForm.getRawValue();
    await this.run(async () => {
      await this.store.updateProject({ name: name.trim(), type, description: description.trim() || null });
      this.editDialog().nativeElement.close();
      this.notice.set('Project updated.');
    }, this.editForm.controls.name);
  }

  /** Null while Add room shows the three ways to add one; a single-room project goes straight to the form. */
  protected readonly addWith = signal<StartChoice | null>(null);

  protected async chooseAdd(choice: StartChoice): Promise<void> {
    if (choice === 'scratch') {
      this.addWith.set('scratch');
      this.focusName();
      return;
    }
    this.roomDialog().nativeElement.close();
    await this.router.navigate(
      choice === 'wizard'
        ? ['/app/projects', this.id(), 'wizard']
        : ['/app/projects', this.id(), 'plans', 'new'],
    );
  }

  protected openRoom(room: RoomResponse | null): void {
    this.addWith.set(this.store.project()?.type === 'house' ? null : 'scratch');
    this.editingRoom.set(room);
    this.submitted.set(false);
    this.roomForm.reset({ name: room?.name ?? '', floorLevel: room?.floorLevel ?? 0, templateId: '' });
    this.roomDialog().nativeElement.showModal();
    if (!room) void this.store.loadTemplates();
  }

  protected async saveRoom(): Promise<void> {
    this.submitted.set(true);
    if (this.roomForm.invalid) return;
    const { name, floorLevel, templateId } = this.roomForm.getRawValue();
    const editing = this.editingRoom();
    await this.run(async () => {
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
          this.roomDialog().nativeElement.close();
          await this.router.navigate(['/app/rooms', room.id]);
          return;
        }
      }
      this.roomDialog().nativeElement.close();
    }, this.roomForm.controls.name);
  }

  protected async deleteRoom(room: RoomResponse): Promise<void> {
    this.deletingRoom.set(room);
    if ((await this.confirmRoom().ask()) && (await this.store.deleteRoom(room.id))) {
      this.notice.set(`“${room.name}” has been deleted.`);
    }
  }

  protected async deleteProject(): Promise<void> {
    const project = this.store.project();
    if (!project || !(await this.confirmProject().ask())) return;
    if (await this.store.deleteProject()) {
      await this.router.navigate(['/app/projects'], {
        state: { notice: `“${project.name}” moved to recently deleted. You can restore it for 30 days.` },
      });
    }
  }

  /** Runs a form action, showing a name error on the field and anything else above the form. */
  private async run(action: () => Promise<void>, nameControl: FormControl<string>): Promise<void> {
    this.busy.set(true);
    this.formError.set(null);
    try {
      await action();
    } catch (e) {
      const apiError = ApiError.from(e);
      const nameError = apiError.fieldError('name');
      if (nameError) {
        nameControl.setErrors({ server: nameError });
      } else if (apiError.status === 412) {
        this.formError.set('This project was changed elsewhere. Close this dialog and try again.');
        void this.store.load(this.id());
      } else {
        this.formError.set(apiError.userMessage);
      }
    } finally {
      this.busy.set(false);
    }
  }
}
