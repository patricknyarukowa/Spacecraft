import {
  ChangeDetectionStrategy,
  Component,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { formatLength } from '@spacecraft/planner/engine';
import { LengthField } from '@spacecraft/planner/floorplan';
import {
  JOB_ERROR_TEXT,
  ProposalPlanComponent,
  ReconstructionApi,
  ReconstructionStore,
  adviceText,
  confidence,
  labelText,
  progressText,
  rememberTutorialSeen,
  shouldShowTutorial,
  wallLabels,
  type AcceptTarget,
} from '@spacecraft/projects/reconstruction';
import { PHOTO_RULES, ProjectsApi, RoomPhotosStore, hasPhotoConsent } from '@spacecraft/projects/state';
import { AuthService } from '@spacecraft/shared/data-access';
import type { PhotoBox, PhotoResponse, ProposedItem, RoomGeometry } from '@spacecraft/shared/models';
import { Alert, Button, Input } from '@spacecraft/shared/ui';
import { PhotoConsent } from './photo-consent';
import { PhotoTutorial } from './photo-tutorial';

type Shape = 'rectangle' | 'current';

/** A rectangle's walls as the server builds them (RoomShapes.Rectangle): w1 along the bottom, counter-clockwise. */
function rectangle(lengthMm: number, widthMm: number, ceilingMm: number): RoomGeometry {
  return {
    schemaVersion: 1,
    source: { provider: 'manual', providerVersion: 1 },
    ceilingHeightMm: ceilingMm,
    corners: [
      { id: 'c1', x: 0, y: 0 },
      { id: 'c2', x: lengthMm, y: 0 },
      { id: 'c3', x: lengthMm, y: widthMm },
      { id: 'c4', x: 0, y: widthMm },
    ],
    walls: ['w1', 'w2', 'w3', 'w4'].map((id, i) => ({
      id,
      from: `c${i + 1}`,
      to: `c${((i + 1) % 4) + 1}`,
      thicknessMm: 100,
    })),
    openings: [],
  } as unknown as RoomGeometry;
}

/** The room's own plan when it is a plain rectangle: its length and width pre-fill the form. */
function rectangleSize(geometry: RoomGeometry): { lengthMm: number; widthMm: number } | null {
  if (geometry.corners.length !== 4) return null;
  const xs = [...new Set(geometry.corners.map((c) => c.x))];
  const ys = [...new Set(geometry.corners.map((c) => c.y))];
  if (xs.length !== 2 || ys.length !== 2) return null;
  return { lengthMm: Math.abs(xs[1] - xs[0]), widthMm: Math.abs(ys[1] - ys[0]) };
}

/**
 * Create a 3D room from photos (PLAN section 15.1, web): room size, photos and their walls, the photo check, finding
 * furniture, then the review. Accepting saves the floor plan, photo walls and furniture and opens the planner.
 */
@Component({
  selector: 'sc-room-from-photos',
  imports: [
    RouterLink,
    Alert,
    Button,
    Input,
    LengthField,
    PhotoConsent,
    PhotoTutorial,
    ProposalPlanComponent,
  ],
  providers: [RoomPhotosStore, ReconstructionStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./projects-page.scss', './room.scss', './room-from-photos.scss'],
  template: `
    <div class="sc-container page">
      <nav aria-label="Breadcrumb">
        <ol class="crumbs">
          <li><a routerLink="/app/projects">Projects</a></li>
          @if (photos.room(); as room) {
            <li>
              <a [routerLink]="['/app/projects', room.projectId]">{{ photos.projectName() ?? 'Project' }}</a>
            </li>
            <li>
              <a [routerLink]="['/app/rooms', room.id]">{{ room.name }}</a>
            </li>
          }
          <li aria-current="page">3D room from photos</li>
        </ol>
      </nav>

      <header class="page__header">
        <div class="page__title">
          <p class="sc-eyebrow">Rooms from photos</p>
          <h1>Create a 3D room from photos</h1>
          <p class="sc-muted">
            Photos are analysed on Spacecraft's own servers, never by an outside AI service. You check
            everything before it is saved.
          </p>
        </div>
        <div class="page__actions">
          <button scButton="secondary" type="button" (click)="tutorial.open()">How to take photos</button>
        </div>
      </header>

      @if (photos.notFound()) {
        <sc-alert tone="danger">This room was not found.</sc-alert>
      } @else if (!enabled()) {
        <sc-alert tone="info">Creating rooms from photos isn't available right now.</sc-alert>
      } @else if (photos.room(); as room) {
        @if (jobs.errorCode() !== 'design_not_empty' && jobs.error(); as error) {
          <sc-alert tone="danger">{{ error }}</sc-alert>
        }

        @if (!jobs.job()) {
          <!-- 1. Room size -->
          <section class="step" aria-labelledby="size-title">
            <h2 id="size-title">1. Room size</h2>
            <fieldset class="choices">
              <legend class="visually-hidden">Floor plan</legend>
              <label class="choice">
                <input
                  type="radio"
                  name="shape"
                  value="rectangle"
                  [checked]="shape() === 'rectangle'"
                  (change)="shape.set('rectangle')"
                />
                <span
                  ><strong>A rectangle</strong><br /><span class="sc-muted small"
                    >Enter the length and width you measured.</span
                  ></span
                >
              </label>
              @if (hasPlan()) {
                <label class="choice">
                  <input
                    type="radio"
                    name="shape"
                    value="current"
                    [checked]="shape() === 'current'"
                    (change)="shape.set('current')"
                  />
                  <span
                    ><strong>Keep my floor plan</strong><br /><span class="sc-muted small"
                      >Use the plan drawn in the editor.</span
                    ></span
                  >
                </label>
              }
            </fieldset>
            <div class="sizes">
              @if (shape() === 'rectangle') {
                <sc-length-field
                  label="Length (walls 1 and 3)"
                  [valueMm]="lengthMm()"
                  [minMm]="1000"
                  [maxMm]="30000"
                  (committed)="lengthMm.set($event)"
                />
                <sc-length-field
                  label="Width (walls 2 and 4)"
                  [valueMm]="widthMm()"
                  [minMm]="1000"
                  [maxMm]="30000"
                  (committed)="widthMm.set($event)"
                />
              }
              <sc-length-field
                label="Ceiling height"
                [valueMm]="ceilingMm()"
                [minMm]="1800"
                [maxMm]="6000"
                (committed)="ceilingMm.set($event)"
              />
            </div>
          </section>

          <!-- 2. Photos and walls -->
          <section class="step" aria-labelledby="walls-title">
            <h2 id="walls-title">2. Photos and walls</h2>
            <p class="sc-muted">
              Choose the photos to use and the wall each one mainly shows. Walls are numbered on the plan.
            </p>
            <div class="walls-layout">
              <sc-proposal-plan
                [geometry]="plan()"
                [highlightWall]="focusWall()"
                label="Floor plan with walls numbered 1 to {{ plan().walls.length }}"
              />
              <div>
                @if (photos.photos().length === 0) {
                  <p class="sc-muted">This room has no photos yet. Add some below.</p>
                }
                <ul class="pick-list" aria-label="Photos to use">
                  @for (photo of photos.photos(); track photo.id; let i = $index) {
                    <li class="pick">
                      <img
                        [src]="media(photo.thumbnailUrl)"
                        alt=""
                        width="96"
                        height="72"
                        loading="lazy"
                        (error)="imageFailed()"
                      />
                      <label class="pick__use">
                        <input
                          type="checkbox"
                          [checked]="chosen().has(photo.id)"
                          (change)="choose(photo, $any($event.target).checked)"
                        />
                        <span
                          >Photo {{ i + 1
                          }}<span class="visually-hidden">: {{ photo.originalFileName }}</span></span
                        >
                      </label>
                      <select
                        scInput
                        [attr.aria-label]="'Wall shown in photo ' + (i + 1)"
                        [disabled]="!chosen().has(photo.id)"
                        (focus)="focusWall.set(chosen().get(photo.id) ?? null)"
                        (change)="assign(photo, $any($event.target).value)"
                      >
                        <option value="" [selected]="!chosen().get(photo.id)">Which wall?</option>
                        @for (wall of wallOptions(); track wall.id) {
                          <option [value]="wall.id" [selected]="chosen().get(photo.id) === wall.id">
                            {{ wall.label }}
                          </option>
                        }
                      </select>
                    </li>
                  }
                </ul>
                <div class="add-photos">
                  <button
                    scButton="secondary"
                    type="button"
                    (click)="picker.click()"
                    [disabled]="photos.remainingSlots() <= 0"
                  >
                    Add photos
                  </button>
                  <input
                    #picker
                    class="visually-hidden"
                    type="file"
                    multiple
                    [accept]="fileTypes"
                    tabindex="-1"
                    aria-hidden="true"
                    (change)="onPicked(picker)"
                  />
                  @if (photos.pending().length > 0) {
                    <span class="sc-muted small" role="status">Uploading {{ photos.pending().length }}…</span>
                  }
                </div>
              </div>
            </div>
          </section>

          @if (startProblem(); as problem) {
            <p class="sc-muted" role="status">{{ problem }}</p>
          }
          <div class="step-actions">
            <a scButton="secondary" [routerLink]="['/app/rooms', room.id]">Cancel</a>
            <button scButton type="button" [disabled]="!!startProblem() || jobs.busy()" (click)="start()">
              Check photos
            </button>
          </div>
        } @else if (jobs.job(); as job) {
          @if (jobs.running()) {
            <!-- 3/4. Checking and finding furniture -->
            <section class="step" aria-labelledby="progress-title" aria-busy="true">
              <h2 id="progress-title">
                {{
                  job.status === 'queued' || job.status === 'checking'
                    ? 'Checking your photos'
                    : 'Finding furniture'
                }}
              </h2>
              <progress max="1" [value]="progress()" aria-labelledby="progress-text"></progress>
              <p id="progress-text" role="status" aria-live="polite">{{ progressLine() }}</p>
              <p class="sc-muted small">
                You can leave this page. The room page shows when the result is ready.
              </p>
              <div class="step-actions">
                <button scButton="secondary" type="button" [disabled]="jobs.busy()" (click)="jobs.cancel()">
                  Cancel
                </button>
              </div>
            </section>
          } @else if (job.status === 'needsAttention' && job.check; as check) {
            <!-- 4. Photo check advice -->
            <section class="step" aria-labelledby="check-title">
              <h2 id="check-title">
                {{ job.canBuild ? 'Some photos could be better' : 'More photos needed' }}
              </h2>
              <ul class="advice">
                @for (advice of check.advice; track $index) {
                  <li [class.advice--blocking]="advice.blocking">{{ advise(advice) }}</li>
                }
              </ul>
              <p class="sc-muted small">
                {{
                  job.canBuild
                    ? 'You can change the photos, or build anyway; furniture on walls without a good photo may be missed.'
                    : 'Add or retake photos, then check again.'
                }}
              </p>
              <div class="step-actions">
                <button scButton="secondary" type="button" (click)="changePhotos()">Change photos</button>
                @if (job.canBuild) {
                  <button scButton type="button" [disabled]="jobs.busy()" (click)="jobs.buildAnyway()">
                    Build anyway
                  </button>
                }
              </div>
            </section>
          } @else if (job.status === 'proposed' && jobs.proposal(); as proposal) {
            <!-- 6. Review -->
            <section class="step" aria-labelledby="review-title">
              <h2 id="review-title">Check what was found</h2>
              <p class="sc-muted">
                Positions are a starting point, not measurements: you can move everything in the planner
                afterwards. Untick anything that isn't in this room.
              </p>
              <div class="review-layout">
                <sc-proposal-plan
                  [geometry]="job.input.geometry"
                  [proposal]="proposal"
                  [choices]="jobs.choices()"
                  label="Floor plan with the furniture found, numbered as in the list"
                />
                <div>
                  <h3>Furniture ({{ jobs.keptCount() }} of {{ proposal.items.length }} kept)</h3>
                  @if (proposal.items.length === 0) {
                    <p class="sc-muted">
                      No furniture was recognised. You can still add items in the planner.
                    </p>
                  }
                  <ul class="found" aria-label="Furniture found">
                    @for (item of proposal.items; track item.id; let i = $index) {
                      <li class="found__item" [class.found__item--off]="!jobs.choices()?.items?.has(item.id)">
                        <div
                          class="crop"
                          [style]="cropStyle(item.photoId, item.box)"
                          role="img"
                          [attr.aria-label]="'Where it was seen in photo ' + photoNumber(item.photoId)"
                        ></div>
                        <div class="found__text">
                          <label class="found__keep">
                            <input
                              type="checkbox"
                              [checked]="jobs.choices()?.items?.has(item.id)"
                              (change)="jobs.keep(item, $any($event.target).checked)"
                            />
                            <strong>{{ i + 1 }}. {{ label(item.label) }}</strong>
                          </label>
                          <span class="sc-muted small">
                            {{ wallName(job.input.geometry, item.wallId) }} ·
                            {{ sure(item.score) }} confidence
                            @if (item.sightings > 1) {
                              · seen in {{ item.sightings }} photos
                            }
                          </span>
                          @if (item.anotherRoom) {
                            <span class="small note">Probably in another room (seen through a doorway).</span>
                          }
                          <select
                            scInput
                            [attr.aria-label]="'Model for item ' + (i + 1)"
                            [disabled]="!jobs.choices()?.items?.has(item.id)"
                            (change)="jobs.swap(item, $any($event.target).value)"
                          >
                            @for (id of models(item); track id) {
                              <option [value]="id" [selected]="jobs.choices()?.items?.get(item.id) === id">
                                {{ modelName(id) }}
                              </option>
                            }
                          </select>
                        </div>
                      </li>
                    }
                  </ul>

                  @if (proposal.openings.length > 0) {
                    <h3>Doors and windows</h3>
                    <ul class="found" aria-label="Doors and windows found">
                      @for (opening of proposal.openings; track opening.id) {
                        <li>
                          <label class="found__keep">
                            <input
                              type="checkbox"
                              [checked]="jobs.choices()?.openings?.has(opening.id)"
                              (change)="jobs.keepOpening(opening.id, $any($event.target).checked)"
                            />
                            {{ opening.type === 'door' ? 'Door' : 'Window' }} on
                            {{ wallName(job.input.geometry, opening.wallId) }},
                            {{ length(opening.widthMm) }} wide
                          </label>
                        </li>
                      }
                    </ul>
                  }
                  @if (!proposal.doorFound) {
                    <p class="sc-muted small">No door was found. You can add one in the floor-plan editor.</p>
                  }
                  @if (proposal.notInCatalogue.length > 0) {
                    <p class="sc-muted small">
                      Also seen, but not in the catalogue: {{ missing(proposal.notInCatalogue) }}.
                    </p>
                  }
                </div>
              </div>
              @if (job.input.shapeKind === 'rectangle' && hasPlan()) {
                <sc-alert tone="info"
                  >Saving replaces the room's floor plan with the
                  {{ length(job.input.geometry.corners[2].x) }} ×
                  {{ length(job.input.geometry.corners[2].y) }} rectangle.</sc-alert
                >
              }
              @if (jobs.errorCode() === 'design_not_empty') {
                <sc-alert tone="info">
                  The current state already has furniture. Put the furniture from your photos in a new design
                  called “From photos”, or replace the current state's furniture?
                  <span class="choice-buttons">
                    <button
                      scButton
                      size="sm"
                      type="button"
                      [disabled]="jobs.busy()"
                      (click)="accept('new-design')"
                    >
                      New design
                    </button>
                    <button
                      scButton="secondary"
                      size="sm"
                      type="button"
                      [disabled]="jobs.busy()"
                      (click)="accept('replace-current')"
                    >
                      Replace furniture
                    </button>
                  </span>
                </sc-alert>
              } @else {
                <div class="step-actions">
                  <button scButton="secondary" type="button" (click)="changePhotos()">Start again</button>
                  <button scButton type="button" [disabled]="jobs.busy()" (click)="accept('current')">
                    Save and open in 3D
                  </button>
                </div>
              }
            </section>
          } @else {
            <section class="step" aria-labelledby="ended-title">
              <h2 id="ended-title">{{ endedTitle() }}</h2>
              @if (job.errorCode) {
                <p>{{ jobError(job.errorCode) }}</p>
              }
              <div class="step-actions">
                <button scButton type="button" (click)="changePhotos()">Start again</button>
              </div>
            </section>
          }
        }
      } @else {
        <p class="sc-muted" role="status">Loading room…</p>
      }
    </div>

    <sc-photo-tutorial #tutorial kind="web" />
    <sc-photo-consent #consent />
  `,
})
export class RoomFromPhotos {
  /** Route parameter (component input binding). */
  readonly id = input.required<string>();

  protected readonly photos = inject(RoomPhotosStore);
  protected readonly jobs = inject(ReconstructionStore);
  private readonly projects = inject(ProjectsApi);
  private readonly reconstructions = inject(ReconstructionApi);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  protected readonly tutorial = viewChild.required<PhotoTutorial>('tutorial');
  private readonly consent = viewChild.required<PhotoConsent>('consent');

  protected readonly fileTypes = PHOTO_RULES.accept;
  protected readonly enabled = signal(true);
  protected readonly shape = signal<Shape>('rectangle');
  protected readonly lengthMm = signal(4000);
  protected readonly widthMm = signal(3000);
  protected readonly ceilingMm = signal(2500);
  /** Photo id -> wall id ('' until a wall is chosen), in the order chosen. */
  protected readonly chosen = signal<ReadonlyMap<string, string>>(new Map());
  protected readonly focusWall = signal<string | null>(null);
  private lastRefresh = 0;

  protected readonly hasPlan = computed(() => (this.photos.room()?.geometry.corners.length ?? 0) >= 3);
  protected readonly plan = computed((): RoomGeometry => {
    const room = this.photos.room();
    return this.shape() === 'current' && room
      ? room.geometry
      : rectangle(this.lengthMm(), this.widthMm(), this.ceilingMm());
  });
  protected readonly wallOptions = computed(() =>
    [...wallLabels(this.plan())].map(([id, label]) => ({ id, label })),
  );
  protected readonly startProblem = computed(() => {
    const picked = [...this.chosen().entries()];
    if (picked.length === 0) return 'Choose at least one photo.';
    if (picked.some(([, wall]) => !wall)) return 'Choose a wall for every photo you use.';
    if (picked.length > 30) return 'Use at most 30 photos.';
    return null;
  });
  protected readonly progress = computed(() => {
    const job = this.jobs.job();
    return job && job.progressTotal > 0 ? job.progressDone / job.progressTotal : 0;
  });
  protected readonly progressLine = computed(() => {
    const job = this.jobs.job();
    return job ? progressText(job.step, job.progressDone, job.progressTotal) : '';
  });
  protected readonly endedTitle = computed(() => {
    switch (this.jobs.status()) {
      case 'failed':
        return 'Something went wrong';
      case 'cancelled':
        return 'Cancelled';
      case 'expired':
        return 'This result has expired';
      default:
        return 'Saved';
    }
  });

  constructor() {
    effect(() => {
      const id = this.id();
      untracked(() => {
        void this.photos.load(id);
        void this.jobs.load(id);
      });
    });
    // Defaults from the room once it loads: its ceiling, its rectangle's size, and its photos' wall tags.
    effect(() => {
      const room = this.photos.room();
      if (!room) return;
      untracked(() => {
        this.ceilingMm.set(room.ceilingHeightMm);
        const size = rectangleSize(room.geometry);
        if (size) {
          this.lengthMm.set(size.lengthMm);
          this.widthMm.set(size.widthMm);
        }
        if (this.hasPlan() && !size) this.shape.set('current');
      });
    });
    void this.reconstructions.capabilities().then(
      (c) => this.enabled.set(c.enabled),
      () => undefined,
    );
    afterNextRender(() => {
      if (shouldShowTutorial()) this.tutorial().open();
    });
    // A different shape can mean different walls: a photo's wall must be chosen again if it no longer exists.
    effect(() => {
      const walls = new Set(this.plan().walls.map((w) => w.id));
      untracked(() => {
        const chosen = this.chosen();
        if ([...chosen.values()].some((w) => w && !walls.has(w))) {
          this.chosen.set(new Map([...chosen].map(([photo, wall]) => [photo, walls.has(wall) ? wall : ''])));
        }
      });
    });
  }

  protected media(path: string | null | undefined): string | null {
    return this.projects.mediaUrl(path);
  }

  protected choose(photo: PhotoResponse, use: boolean): void {
    const next = new Map(this.chosen());
    if (use) {
      const walls = new Set(this.plan().walls.map((w) => w.id));
      next.set(photo.id, photo.wallTag && walls.has(photo.wallTag) ? photo.wallTag : '');
    } else {
      next.delete(photo.id);
    }
    this.chosen.set(next);
  }

  protected assign(photo: PhotoResponse, wallId: string): void {
    this.chosen.set(new Map(this.chosen()).set(photo.id, wallId));
    this.focusWall.set(wallId || null);
  }

  protected onPicked(picker: HTMLInputElement): void {
    const files = [...(picker.files ?? [])];
    picker.value = '';
    void this.addFiles(files);
  }

  private async addFiles(files: File[]): Promise<void> {
    if (files.length === 0) return;
    if (!hasPhotoConsent(this.auth.user()) && !(await this.consent().ask())) return;
    this.photos.enqueue(files);
  }

  protected async start(): Promise<void> {
    // The photo notice covers the analysis from version 2 (ADR-116); the server checks it too.
    if (!hasPhotoConsent(this.auth.user()) && !(await this.consent().ask('analyse'))) return;
    const shape = this.shape();
    await this.jobs.start({
      shape: {
        kind: shape,
        lengthMm: shape === 'rectangle' ? this.lengthMm() : null,
        widthMm: shape === 'rectangle' ? this.widthMm() : null,
      },
      ceilingHeightMm: this.ceilingMm(),
      photos: [...this.chosen()].map(([photoId, wallId]) => ({ photoId, wallId })),
    });
  }

  /** Back to choosing photos, keeping the choices that are still valid. */
  protected changePhotos(): void {
    const job = this.jobs.job();
    if (job) {
      this.chosen.set(
        new Map(
          job.input.photos
            .filter((p) => this.photos.photos().some((x) => x.id === p.photoId))
            .map((p) => [p.photoId, p.wallId]),
        ),
      );
    }
    this.jobs.reset();
    void this.photos.refreshPhotos();
  }

  protected async accept(target: AcceptTarget): Promise<void> {
    // "current" is refused with design_not_empty when the current state has furniture; the page then asks.
    const result = await this.jobs.accept(target);
    if (result) {
      rememberTutorialSeen(true); // built one room: the tutorial stops opening by itself (§15.5)
      await this.router.navigate(['/app/designs', result.designId]); // the planner opens in the 3D orbit view
    }
  }

  protected photoNumber(photoId: string): number | null {
    const index = this.photos.photos().findIndex((p) => p.id === photoId);
    return index < 0 ? null : index + 1;
  }

  protected advise(advice: Parameters<typeof adviceText>[0]): string {
    const geometry = this.jobs.job()?.input.geometry ?? this.plan();
    const walls = wallLabels(geometry);
    return adviceText(advice, {
      photoNumber: (id) => this.photoNumber(id),
      wallLabel: (id) => walls.get(id) ?? 'a wall',
    });
  }

  protected wallName(geometry: RoomGeometry, wallId: string): string {
    return wallLabels(geometry).get(wallId) ?? 'a wall';
  }

  protected label(text: string): string {
    return labelText(text);
  }

  protected sure(score: number): string {
    return confidence(score).toLowerCase();
  }

  protected models(item: ProposedItem): string[] {
    return [item.catalogueItemId, ...item.alternatives];
  }

  protected modelName(id: string): string {
    return this.jobs.catalogue().get(id)?.name ?? 'Catalogue item';
  }

  protected missing(sightings: readonly { label: string }[]): string {
    return [...new Set(sightings.map((s) => labelText(s.label).toLowerCase()))].join(', ');
  }

  protected length(mm: number): string {
    return formatLength(mm, 'metric');
  }

  protected jobError(code: string): string {
    return JOB_ERROR_TEXT[code] ?? 'Something went wrong. Please try again.';
  }

  /**
   * Shows the part of the user's own photo where the item was seen, by sizing and offsetting the signed photo URL as a
   * CSS background (no canvas, so nothing is copied out of the image).
   */
  protected cropStyle(photoId: string, box: PhotoBox): Record<string, string> {
    const photo = this.photos.photos().find((p) => p.id === photoId);
    const url = this.media(photo?.thumbnailUrl);
    if (!url) return {};
    const w = Math.max(box.w, 0.05);
    const h = Math.max(box.h, 0.05);
    const x = w >= 1 ? 0 : (box.x / (1 - w)) * 100;
    const y = h >= 1 ? 0 : (box.y / (1 - h)) * 100;
    return {
      'background-image': `url("${url.replace(/["\\\n]/g, '')}")`,
      'background-size': `${100 / w}% ${100 / h}%`,
      'background-position': `${Math.min(100, Math.max(0, x))}% ${Math.min(100, Math.max(0, y))}%`,
    };
  }

  protected imageFailed(): void {
    const now = Date.now();
    if (now - this.lastRefresh < 30_000) return;
    this.lastRefresh = now;
    void this.photos.refreshPhotos();
  }
}
