import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  OnInit,
  computed,
  Injector,
  afterNextRender,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { LucideBox, LucideHouse, LucidePlus, LucideRotateCcw } from '@lucide/angular';
import { ProjectsApi, ProjectsStore, type ProjectQuery } from '@spacecraft/projects/state';
import { ApiError, AuthService } from '@spacecraft/shared/data-access';
import type { ProjectResponse, ProjectType, RoomTemplateResponse } from '@spacecraft/shared/models';
import { Alert, Button, FormField, Input, Pagination, controlError } from '@spacecraft/shared/ui';
import { StartChoices, type StartChoice } from './start-choices';

const RESTORE_DAYS = 30;

type SortOption = NonNullable<ProjectQuery['sort']>;

/** The dashboard: the person's projects as cards, with search, filters and "recently deleted". */
@Component({
  selector: 'sc-projects',
  imports: [
    DatePipe,
    ReactiveFormsModule,
    RouterLink,
    Alert,
    Button,
    FormField,
    Input,
    Pagination,
    StartChoices,
    LucideBox,
    LucideHouse,
    LucidePlus,
    LucideRotateCcw,
  ],
  providers: [ProjectsStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './projects-page.scss',
  template: `
    <div class="sc-container page">
      @if (notice()) {
        <sc-alert tone="success">{{ notice() }}</sc-alert>
      }

      <header class="page__header">
        <div class="page__title">
          <p class="sc-eyebrow">{{ deletedView() ? 'Recently deleted' : 'Dashboard' }}</p>
          <h1>{{ deletedView() ? 'Recently deleted' : 'Hello, ' + firstName() }}</h1>
          @if (deletedView()) {
            <p class="sc-muted">
              Deleted projects can be restored for {{ restoreDays }} days, then they are erased.
            </p>
          }
        </div>
        <div class="actions">
          @if (deletedView()) {
            <button scButton="secondary" type="button" (click)="showDeleted(false)">Back to projects</button>
          } @else {
            <button scButton type="button" (click)="openCreate()">
              <svg lucidePlus aria-hidden="true"></svg> New project
            </button>
          }
        </div>
      </header>

      @if (store.lastDeleted(); as deleted) {
        <sc-alert tone="info">
          “{{ deleted.name }}” moved to recently deleted.
          <button scButton="secondary" size="sm" type="button" (click)="undo(deleted.id)">Undo</button>
        </sc-alert>
      }
      @if (store.actionError() || store.error(); as error) {
        <sc-alert tone="danger">
          {{ error }}
          <button scButton="secondary" size="sm" type="button" (click)="store.load()">Try again</button>
        </sc-alert>
      }

      <form
        class="toolbar"
        [formGroup]="filters"
        role="search"
        aria-label="Find projects"
        (ngSubmit)="search()"
      >
        <sc-form-field class="toolbar__search" label="Search">
          <input scInput type="search" formControlName="search" maxlength="100" placeholder="Project name" />
        </sc-form-field>
        <sc-form-field label="Type">
          <select scInput formControlName="type">
            <option value="">All projects</option>
            <option value="house">Houses</option>
            <option value="room">Single rooms</option>
          </select>
        </sc-form-field>
        <sc-form-field label="Sort by">
          <select scInput formControlName="sort">
            <option value="-updatedAt">Recently updated</option>
            <option value="-createdAt">Newest first</option>
            <option value="name">Name (A–Z)</option>
          </select>
        </sc-form-field>
      </form>

      <p class="visually-hidden" role="status">{{ resultsText() }}</p>

      @if (store.loading() && !store.loaded()) {
        <p class="sc-muted" role="status">Loading projects…</p>
      } @else if (store.items().length === 0) {
        <section class="empty" aria-labelledby="empty-title">
          @if (deletedView()) {
            <h2 id="empty-title">Nothing here</h2>
            <p class="sc-muted">Projects you delete stay here for {{ restoreDays }} days.</p>
          } @else if (hasFilters()) {
            <h2 id="empty-title">No projects match</h2>
            <p class="sc-muted">Try a different name or type.</p>
          } @else {
            <h2 id="empty-title">Start your first project</h2>
            <p class="sc-muted">
              A project is a single room or a whole house. Add photos of each room, then build and redesign
              it.
            </p>
            <button scButton type="button" (click)="openCreate()">
              <svg lucidePlus aria-hidden="true"></svg> New project
            </button>
          }
        </section>
      } @else {
        <ul class="grid" aria-label="Projects">
          @for (project of store.items(); track project.id) {
            <li class="tile">
              <div class="tile__media">
                @if (thumbnail(project); as src) {
                  <img
                    [src]="src"
                    alt=""
                    loading="lazy"
                    decoding="async"
                    (error)="thumbnailFailed(project.id)"
                  />
                } @else if (project.type === 'house') {
                  <svg lucideHouse aria-hidden="true"></svg>
                } @else {
                  <svg lucideBox aria-hidden="true"></svg>
                }
              </div>
              <div class="tile__body">
                <h2>
                  @if (deletedView()) {
                    {{ project.name }}
                  } @else {
                    <a class="tile__link" [routerLink]="['/app/projects', project.id]">{{ project.name }}</a>
                  }
                </h2>
                <p class="meta">
                  <span>{{ project.type === 'house' ? 'House' : 'Single room' }}</span>
                  @if (project.type === 'house') {
                    <span>{{ plural(project.roomCount, 'room') }}</span>
                  }
                  <span>{{ plural(project.photoCount, 'photo') }}</span>
                </p>
                @if (deletedView() && project.deletedAt) {
                  <p class="meta">Erased after {{ restoreBy(project.deletedAt) | date: 'mediumDate' }}</p>
                  <div class="tile__actions">
                    <button scButton="secondary" size="sm" type="button" (click)="restore(project)">
                      <svg lucideRotateCcw aria-hidden="true"></svg> Restore
                    </button>
                  </div>
                } @else {
                  <p class="meta">Updated {{ project.updatedAt | date: 'mediumDate' }}</p>
                }
              </div>
            </li>
          }
        </ul>
        <sc-pagination
          [page]="store.page()"
          [pageSize]="store.pageSize()"
          [total]="store.total()"
          label="Project pages"
          (pageChange)="store.goToPage($event)"
        />
      }

      @if (!deletedView()) {
        <p class="sc-muted">
          <button class="link-button" type="button" (click)="showDeleted(true)">
            Recently deleted projects
          </button>
        </p>
      }
    </div>

    <dialog #createDialog class="sc-dialog--wide" aria-labelledby="create-title" (close)="resetCreate()">
      @if (startWith() === null) {
        <div class="sc-dialog__body sc-form">
          <h2 id="create-title">New project</h2>
          <sc-start-choices label="How do you want to start?" (chosen)="choose($event)" />
          <div class="sc-dialog__actions">
            <button scButton="ghost" type="button" (click)="createDialog.close()">Cancel</button>
          </div>
        </div>
      } @else {
        <form class="sc-dialog__body sc-form" [formGroup]="createForm" (ngSubmit)="create()" novalidate>
          <h2 id="create-title">
            {{ startWith() === 'trace' ? 'New house from a floor plan' : 'New project' }}
          </h2>
          @if (startWith() === 'trace') {
            <p class="sc-muted">
              Name the house, then upload a picture of its floor plan. Each room you trace becomes a room of
              the house.
            </p>
          }
          @if (createError()) {
            <sc-alert tone="danger">{{ createError() }}</sc-alert>
          }
          <sc-form-field label="Name" [error]="error(createForm.controls.name)">
            <input scInput type="text" formControlName="name" maxlength="100" autocomplete="off" />
          </sc-form-field>
          @if (startWith() === 'scratch') {
            <fieldset class="radio-group">
              <legend>What are you planning?</legend>
              <label>
                <input type="radio" formControlName="type" value="room" />
                <span>A single room<small>One room, such as a bedroom you want to redecorate.</small></span>
              </label>
              <label>
                <input type="radio" formControlName="type" value="house" />
                <span>A house<small>Several rooms on one or more floors.</small></span>
              </label>
            </fieldset>
          }
          @if (startWith() === 'trace' || createForm.controls.type.value === 'house') {
            <fieldset class="radio-group">
              <legend>Ground</legend>
              <label>
                <input type="radio" formControlName="ground" value="flat" />
                <span>Flat<small>Most plots. You can slope it later.</small></span>
              </label>
              <label>
                <input type="radio" formControlName="ground" value="sloped" data-testid="ground-sloped" />
                <span>Sloped<small>Hills, mountains or rocky ground.</small></span>
              </label>
            </fieldset>
          }
          @if (startWith() === 'scratch' && createForm.controls.type.value === 'room') {
            <sc-form-field label="Start from" hint="You can change the shape and size later.">
              <select scInput formControlName="templateId">
                <option value="">A plain 3 × 4 m room</option>
                @for (template of templates(); track template.id) {
                  <option [value]="template.id">{{ template.name }}</option>
                }
              </select>
            </sc-form-field>
          }
          <sc-form-field
            label="Description"
            [optional]="true"
            [error]="error(createForm.controls.description)"
          >
            <textarea scInput formControlName="description" rows="3" maxlength="1000"></textarea>
          </sc-form-field>
          <div class="sc-dialog__actions">
            <button scButton type="submit" [disabled]="creating()">
              {{
                creating()
                  ? 'Creating…'
                  : startWith() === 'trace'
                    ? 'Next: upload the plan'
                    : 'Create project'
              }}
            </button>
            <button scButton="ghost" type="button" (click)="startWith.set(null)">Back</button>
          </div>
        </form>
      }
    </dialog>
  `,
})
export class Projects implements OnInit {
  protected readonly store = inject(ProjectsStore);
  private readonly api = inject(ProjectsApi);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly createDialog = viewChild.required<ElementRef<HTMLDialogElement>>('createDialog');
  private readonly injector = inject(Injector);

  /** The chosen button disappears with the choices; keyboard focus moves on to the form's first field. */
  private focusName(): void {
    afterNextRender(
      () =>
        this.createDialog()
          .nativeElement.querySelector<HTMLInputElement>('input[formcontrolname="name"]')
          ?.focus(),
      { injector: this.injector },
    );
  }

  protected readonly restoreDays = RESTORE_DAYS;
  protected readonly notice = signal(readNotice(this.router));
  protected readonly firstName = computed(() => this.auth.user()?.displayName.split(' ')[0] ?? 'there');
  protected readonly deletedView = computed(() => this.store.query().deleted === true);
  protected readonly hasFilters = computed(() => !!this.store.query().search || !!this.store.query().type);
  protected readonly resultsText = computed(() =>
    this.store.loaded() ? `${this.plural(this.store.total(), 'project')} found` : '',
  );
  protected readonly templates = signal<readonly RoomTemplateResponse[]>([]);
  protected readonly creating = signal(false);
  protected readonly submitted = signal(false);
  protected readonly createError = signal<string | null>(null);
  /** Null while the dialog shows the three ways to start. */
  protected readonly startWith = signal<StartChoice | null>(null);
  private readonly brokenThumbnails = signal<ReadonlySet<string>>(new Set());

  protected readonly filters = new FormGroup({
    search: new FormControl('', { nonNullable: true }),
    type: new FormControl<ProjectType | ''>('', { nonNullable: true }),
    sort: new FormControl<SortOption>('-updatedAt', { nonNullable: true }),
  });

  protected readonly createForm = new FormGroup({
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

  ngOnInit(): void {
    void this.store.load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const subscription = this.filters.valueChanges.subscribe(() => {
      clearTimeout(timer);
      timer = setTimeout(() => this.search(), 250);
    });
    this.destroyRef.onDestroy(() => {
      clearTimeout(timer);
      subscription.unsubscribe();
    });
  }

  protected search(): void {
    const { search, type, sort } = this.filters.getRawValue();
    void this.store.setQuery({ search: search.trim() || null, type: type || null, sort });
  }

  protected showDeleted(deleted: boolean): void {
    this.store.dismissUndo();
    this.notice.set(null);
    void this.store.setQuery({ deleted });
  }

  protected async undo(id: string): Promise<void> {
    if (await this.store.restore(id)) {
      this.notice.set('Project restored.');
    }
  }

  protected async restore(project: ProjectResponse): Promise<void> {
    if (await this.store.restore(project.id)) {
      this.notice.set(`“${project.name}” has been restored.`);
    }
  }

  protected thumbnail(project: ProjectResponse): string | null {
    return this.brokenThumbnails().has(project.id) ? null : this.api.mediaUrl(project.coverThumbnailUrl);
  }

  /** Signed links expire after a few minutes; an old page falls back to the icon rather than a broken image. */
  protected thumbnailFailed(id: string): void {
    this.brokenThumbnails.update((set) => new Set(set).add(id));
  }

  protected restoreBy(deletedAt: string): Date {
    return new Date(new Date(deletedAt).getTime() + RESTORE_DAYS * 24 * 60 * 60 * 1000);
  }

  protected plural(count: number, noun: string): string {
    return `${count} ${noun}${count === 1 ? '' : 's'}`;
  }

  protected error(control: FormControl<string>): string | null {
    return controlError(control, this.submitted());
  }

  protected async openCreate(): Promise<void> {
    this.createDialog().nativeElement.showModal();
    if (this.templates().length === 0) {
      try {
        this.templates.set(await this.api.listTemplates());
      } catch {
        // The plain room is always available; templates are a convenience.
      }
    }
  }

  protected async choose(choice: StartChoice): Promise<void> {
    if (choice === 'wizard') {
      this.createDialog().nativeElement.close();
      await this.router.navigate(['/app/new/wizard']);
      return;
    }
    this.startWith.set(choice);
    this.focusName();
  }

  protected resetCreate(): void {
    this.startWith.set(null);
    this.createForm.reset();
    this.submitted.set(false);
    this.createError.set(null);
  }

  /** Where a new project goes next: tracing, its one room's first step, or its list of rooms (ADR-159). */
  private async afterCreate(project: ProjectResponse, tracing: boolean): Promise<string[]> {
    if (tracing) return ['/app/projects', project.id, 'plans', 'new'];
    if (project.type === 'room') {
      try {
        const [room] = await this.api.listRooms(project.id);
        if (room) return ['/app/rooms', room.id];
      } catch {
        // The project page lists it, and can be tried again.
      }
    }
    return ['/app/projects', project.id];
  }

  protected async create(): Promise<void> {
    this.submitted.set(true);
    this.createError.set(null);
    if (this.createForm.invalid) {
      return;
    }
    const { name, templateId, description, ground } = this.createForm.getRawValue();
    const tracing = this.startWith() === 'trace';
    const type: ProjectType = tracing ? 'house' : this.createForm.controls.type.value;
    this.creating.set(true);
    try {
      const project = await this.store.create({
        name: name.trim(),
        type,
        description: description.trim() || null,
        templateId: type === 'room' && templateId ? templateId : null,
        ground: type === 'house' ? ground : null,
      });
      this.createDialog().nativeElement.close();
      await this.router.navigate(await this.afterCreate(project, tracing));
    } catch (e) {
      const apiError = ApiError.from(e);
      const nameError = apiError.fieldError('name');
      if (nameError) {
        this.createForm.controls.name.setErrors({ server: nameError });
      } else {
        this.createError.set(apiError.userMessage);
      }
    } finally {
      this.creating.set(false);
    }
  }
}

export function readNotice(router: Router): string | null {
  const state = router.currentNavigation()?.extras.state ?? history.state;
  const notice = (state as { notice?: unknown } | null)?.notice;
  return typeof notice === 'string' ? notice : null;
}
