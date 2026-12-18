import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  computed,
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
  IonCheckbox,
  IonContent,
  IonHeader,
  IonItem,
  IonLabel,
  IonList,
  IonProgressBar,
  IonRadio,
  IonRadioGroup,
  IonSelect,
  IonSelectOption,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { formatLength } from '@spacecraft/planner/engine';
import { LengthField } from '@spacecraft/planner/floorplan';
import {
  JOB_ERROR_TEXT,
  PhotoCropComponent,
  ProposalPlanComponent,
  ReconstructionApi,
  ReconstructionStore,
  MIN_PHOTOGRAPHED_WALL_MM,
  ShapeEditor,
  adviceText,
  confidence,
  labelText,
  progressText,
  rememberTutorialSeen,
  wallLabels,
  itemTitle,
  openingTitle,
  BOX_NOTE,
  CURTAINS_NOTE,
  type AcceptTarget,
  type PlanPick,
} from '@spacecraft/projects/reconstruction';
import {
  PHOTO_RULES,
  ProjectsApi,
  RoomPhotosStore,
  hasPhotoConsent,
  photoProblem,
} from '@spacecraft/projects/state';
import { ApiError, AuthService } from '@spacecraft/shared/data-access';
import type { CheckAdvice, PhotoResponse, ProposedItem, RoomGeometry } from '@spacecraft/shared/models';
import { Alert } from '@spacecraft/shared/ui';
import { filter, lastValueFrom } from 'rxjs';
import { PhotoCapture } from './photo-capture';
import { PhotoConsentSheet } from './photo-consent.sheet';
import { PhotoTutorialSheet } from './photo-tutorial.sheet';

/** `walls`: typed wall by wall from a rectangle or an L, with recesses and box-outs (ADR-120); `current`: the saved plan. */
type Shape = 'walls' | 'current';

interface Shot {
  readonly photo: PhotoResponse;
  readonly wallId: string;
}

/**
 * Standing in the room facing a wall, turning right faces the wall before it: walls run counter-clockwise seen from
 * above, and turning right is clockwise. Walls that already have a photo are skipped; null once every wall has one.
 */
export function nextWall(walls: readonly string[], facing: string, done: ReadonlySet<string>): string | null {
  const start = walls.indexOf(facing);
  if (start < 0) return walls.find((w) => !done.has(w)) ?? null;
  for (let step = 1; step <= walls.length; step++) {
    const wall = walls[(start - step + walls.length * 2) % walls.length];
    if (!done.has(wall)) return wall;
  }
  return null;
}

/**
 * Create a 3D room from photos on Android (PLAN section 15.1): the tutorial, the room size, a guided camera sequence
 * (tap the wall you face, take its photo, turn right, then optional door and window close-ups), the photo check with
 * Retake, progress, and the review. Accepting saves everything and opens the planner in 3D.
 */
@Component({
  selector: 'sc-room-from-photos-page',
  imports: [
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
    IonCheckbox,
    IonRadioGroup,
    IonRadio,
    IonSelect,
    IonSelectOption,
    IonProgressBar,
    Alert,
    LengthField,
    ProposalPlanComponent,
    PhotoCropComponent,
    PhotoConsentSheet,
    PhotoTutorialSheet,
  ],
  providers: [RoomPhotosStore, ReconstructionStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./projects.page.scss', './room-from-photos.page.scss'],
  template: `
    <ion-header class="ion-no-border">
      <ion-toolbar>
        <ion-buttons slot="start">
          <ion-back-button [defaultHref]="'/rooms/' + id()" />
        </ion-buttons>
        <ion-title>3D room from photos</ion-title>
        <ion-buttons slot="end">
          <ion-button (click)="tutorial().show()">How to</ion-button>
        </ion-buttons>
      </ion-toolbar>
    </ion-header>

    <ion-content class="ion-padding">
      @if (photos.notFound()) {
        <sc-alert tone="danger">This room was not found.</sc-alert>
      } @else if (!enabled()) {
        <sc-alert tone="info">Creating rooms from photos isn't available right now.</sc-alert>
      } @else if (photos.room(); as room) {
        @if (problem() || (jobs.errorCode() !== 'design_not_empty' && jobs.error()); as error) {
          <sc-alert tone="danger">{{ error }}</sc-alert>
        }

        @if (!jobs.job()) {
          @if (stage() === 'size') {
            <section aria-labelledby="size-title">
              <h1 id="size-title">Room shape and size</h1>
              <p class="muted">
                Measure each wall along the floor; corners are right angles. Photos are analysed on
                Spacecraft's own servers, never by an outside AI service.
              </p>
              <ion-radio-group [value]="shapeChoice()" (ionChange)="chooseShape($event.detail.value)">
                <ion-item lines="none"
                  ><ion-radio value="rectangle" labelPlacement="end"
                    >Rectangle (four walls)</ion-radio
                  ></ion-item
                >
                <ion-item lines="none"
                  ><ion-radio value="l-shape" labelPlacement="end">L-shape (six walls)</ion-radio></ion-item
                >
                @if (editor.customised()) {
                  <ion-item lines="none"
                    ><ion-radio value="custom" labelPlacement="end"
                      >Your shape, with recesses and box-outs</ion-radio
                    ></ion-item
                  >
                }
                @if (hasPlan()) {
                  <ion-item lines="none"
                    ><ion-radio value="current" labelPlacement="end">Keep my floor plan</ion-radio></ion-item
                  >
                }
              </ion-radio-group>
              @if (shape() === 'walls') {
                <sc-proposal-plan
                  [geometry]="plan()"
                  [highlightWall]="facing()"
                  label="Room shape with walls numbered 1 to {{ walls().length }}"
                />
                <ul class="wall-lengths" aria-label="Wall lengths">
                  @for (row of editor.rows(); track row.index) {
                    <li (focusin)="facing.set('w' + (row.index + 1))">
                      @if (row.workedOut) {
                        <p>
                          <strong>{{ row.name }}</strong>: {{ editor.length(row.lengthMm) }}
                          <span class="muted">(worked out)</span>
                        </p>
                      } @else {
                        <sc-length-field
                          [label]="row.name"
                          [valueMm]="row.lengthMm"
                          [minMm]="100"
                          [maxMm]="30000"
                          (committed)="editor.setLength(row.index, $event)"
                        />
                      }
                    </li>
                  }
                </ul>
                <p class="muted">{{ editor.workedOutNote() }}</p>
                @for (problem of editor.problems(); track problem.message) {
                  <sc-alert tone="danger">{{ problem.message }}</sc-alert>
                }
                <details
                  class="feature"
                  [open]="featureOpen()"
                  (toggle)="featureOpen.set($any($event.target).open)"
                >
                  <summary>Add a recess or box-out</summary>
                  <ion-select
                    label="Wall"
                    labelPlacement="stacked"
                    interface="popover"
                    [value]="featureWall()"
                    (ionChange)="featureWall.set(+$event.detail.value)"
                  >
                    @for (row of editor.rows(); track row.index) {
                      <ion-select-option [value]="row.index"
                        >{{ row.name }} ({{ editor.length(row.lengthMm) }})</ion-select-option
                      >
                    }
                  </ion-select>
                  <ion-radio-group [value]="featureKind()" (ionChange)="featureKind.set($event.detail.value)">
                    <ion-item lines="none"
                      ><ion-radio value="box-out" labelPlacement="end"
                        >Box-out: the wall comes into the room</ion-radio
                      ></ion-item
                    >
                    <ion-item lines="none"
                      ><ion-radio value="recess" labelPlacement="end"
                        >Recess: the wall goes back</ion-radio
                      ></ion-item
                    >
                  </ion-radio-group>
                  <sc-length-field
                    label="From the start of the wall"
                    [valueMm]="featureOffset()"
                    [minMm]="0"
                    [maxMm]="30000"
                    (committed)="featureOffset.set($event)"
                  />
                  <sc-length-field
                    label="Width"
                    [valueMm]="featureWidth()"
                    [minMm]="100"
                    [maxMm]="30000"
                    (committed)="featureWidth.set($event)"
                  />
                  <sc-length-field
                    label="Depth"
                    [valueMm]="featureDepth()"
                    [minMm]="100"
                    [maxMm]="30000"
                    (committed)="featureDepth.set($event)"
                  />
                  @if (featureError(); as error) {
                    <sc-alert tone="danger">{{ error }}</sc-alert>
                  }
                  <ion-button fill="outline" expand="block" (click)="addFeature()"
                    >Add to the wall</ion-button
                  >
                </details>
                <ion-button fill="clear" (click)="editor.undo()" [disabled]="!editor.canUndo()"
                  >Undo</ion-button
                >
              }
              <sc-length-field
                label="Ceiling height"
                [valueMm]="ceilingMm()"
                [minMm]="1800"
                [maxMm]="6000"
                (committed)="ceilingMm.set($event)"
              />
              <ion-button
                expand="block"
                (click)="stage.set('capture')"
                [disabled]="shape() === 'walls' && !editor.valid()"
                >Next: photos</ion-button
              >
            </section>
          } @else {
            <section aria-labelledby="capture-title">
              <h1 id="capture-title">{{ captureTitle() }}</h1>
              <sc-proposal-plan
                [geometry]="plan()"
                [highlightWall]="facing()"
                label="Floor plan with walls numbered 1 to {{ walls().length }}"
              />
              @if (!facing() && shots().size === 0) {
                <p class="muted">Stand in a corner or the doorway. Which wall are you facing?</p>
                <div class="wall-buttons">
                  @for (wall of wallOptions(); track wall.id) {
                    <ion-button fill="outline" (click)="facing.set(wall.id)">{{ wall.label }}</ion-button>
                  }
                </div>
              } @else if (facing(); as wallId) {
                <p class="muted">Step back so the floor and the ceiling are both in the picture.</p>
                <ion-button expand="block" [disabled]="busy()" (click)="shoot(wallId)">
                  {{ busy() ? 'Uploading…' : 'Take the photo of ' + wallName(wallId) }}
                </ion-button>
                <ion-button expand="block" fill="outline" [disabled]="busy()" (click)="fromGallery(wallId)"
                  >Choose from the gallery</ion-button
                >
                <ion-button expand="block" fill="clear" [disabled]="busy()" (click)="skip(wallId)"
                  >Skip this wall</ion-button
                >
              } @else {
                <p class="muted">Add close-ups of doors and windows if you like, then check the photos.</p>
                <ion-select
                  label="Close-up of a door or window on"
                  labelPlacement="floating"
                  interface="action-sheet"
                  [value]="extraWall()"
                  (ionChange)="extraWall.set($event.detail.value)"
                >
                  @for (wall of wallOptions(); track wall.id) {
                    <ion-select-option [value]="wall.id">{{ wall.label }}</ion-select-option>
                  }
                </ion-select>
                <ion-button
                  expand="block"
                  fill="outline"
                  [disabled]="busy() || !extraWall()"
                  (click)="shootExtra()"
                >
                  {{ busy() ? 'Uploading…' : 'Take a close-up' }}
                </ion-button>
              }

              @if (allShots().length > 0) {
                <h2>Photos</h2>
                <ion-list lines="full" aria-label="Photos taken">
                  @for (shot of allShots(); track shot.photo.id) {
                    <ion-item>
                      <img
                        slot="start"
                        class="thumb"
                        [src]="media(shot.photo.thumbnailUrl)"
                        alt=""
                        (error)="imageFailed()"
                      />
                      <ion-label
                        >{{ wallName(shot.wallId) }}{{ isExtra(shot) ? ' (close-up)' : '' }}</ion-label
                      >
                      <ion-button slot="end" fill="clear" [disabled]="busy()" (click)="retake(shot)"
                        >Retake</ion-button
                      >
                      <ion-button
                        slot="end"
                        fill="clear"
                        color="danger"
                        [disabled]="busy()"
                        [attr.aria-label]="'Delete the photo of ' + wallName(shot.wallId)"
                        (click)="remove(shot)"
                        >Delete</ion-button
                      >
                    </ion-item>
                  }
                </ion-list>
              }
              <div class="actions">
                <ion-button fill="outline" (click)="stage.set('size')">Back</ion-button>
                <ion-button [disabled]="allShots().length === 0 || busy() || jobs.busy()" (click)="start()"
                  >Check photos</ion-button
                >
              </div>
            </section>
          }
        } @else if (jobs.job(); as job) {
          @if (jobs.running()) {
            <section aria-labelledby="progress-title" aria-busy="true">
              <h1 id="progress-title">
                {{
                  job.status === 'queued' || job.status === 'checking'
                    ? 'Checking your photos'
                    : 'Finding furniture'
                }}
              </h1>
              <ion-progress-bar [value]="progress()" aria-labelledby="progress-text" />
              <p id="progress-text" role="status" aria-live="polite">{{ progressLine() }}</p>
              <p class="muted">You can leave this screen. The room shows when the result is ready.</p>
              <ion-button expand="block" fill="outline" [disabled]="jobs.busy()" (click)="jobs.cancel()"
                >Cancel</ion-button
              >
            </section>
          } @else if (job.status === 'needsAttention' && job.check; as check) {
            <section aria-labelledby="check-title">
              <h1 id="check-title">
                {{ job.canBuild ? 'Some photos could be better' : 'More photos needed' }}
              </h1>
              <ion-list lines="full" aria-label="Advice">
                @for (advice of check.advice; track $index) {
                  <ion-item>
                    <ion-label class="ion-text-wrap" [class.danger]="advice.blocking">{{
                      advise(advice)
                    }}</ion-label>
                    @if (advice.wallId) {
                      <ion-button slot="end" fill="clear" [disabled]="busy()" (click)="retakeFor(advice)">
                        {{ advice.photoId ? 'Retake' : 'Take' }}
                      </ion-button>
                    }
                  </ion-item>
                }
              </ion-list>
              <div class="actions">
                <ion-button fill="outline" (click)="changePhotos()">Change photos</ion-button>
                @if (job.canBuild) {
                  <ion-button [disabled]="jobs.busy()" (click)="jobs.buildAnyway()">Build anyway</ion-button>
                }
              </div>
            </section>
          } @else if (job.status === 'proposed' && jobs.proposal(); as proposal) {
            <section aria-labelledby="review-title">
              <h1 id="review-title">Check what was found</h1>
              <p class="muted">
                Positions are a starting point: you can move everything in the planner. Untick anything that
                isn't in this room.
              </p>
              <sc-proposal-plan
                [geometry]="job.input.geometry"
                [proposal]="proposal"
                [choices]="jobs.choices()"
                [interactive]="true"
                [picked]="picked()"
                (pickedChange)="onPick($event)"
                label="Floor plan with the furniture, doors and windows found. Tap one to find it in the list."
              />
              <p class="muted">Tap anything on the plan to find it in the list.</p>
              <div class="group-head">
                <h2>Furniture ({{ jobs.keptCount() }} of {{ proposal.items.length }} kept)</h2>
                @if (proposal.items.length > 1) {
                  <span>
                    <ion-button size="small" fill="clear" (click)="jobs.keepAll('items', true)"
                      >Tick all</ion-button
                    >
                    <ion-button size="small" fill="clear" (click)="jobs.keepAll('items', false)"
                      >Untick all</ion-button
                    >
                  </span>
                }
              </div>
              <ion-list lines="full" aria-label="Furniture found">
                @for (item of proposal.items; track item.id; let i = $index) {
                  <ion-item
                    [id]="'found-item-' + item.id"
                    [class.found--off]="!jobs.choices()?.items?.has(item.id)"
                    [class.found--picked]="picked()?.kind === 'item' && picked()?.id === item.id"
                  >
                    <ion-checkbox
                      slot="start"
                      [checked]="!!jobs.choices()?.items?.has(item.id)"
                      (ionChange)="jobs.keep(item, $event.detail.checked)"
                      [attr.aria-label]="i + 1 + '. ' + title(item)"
                    />
                    <sc-photo-crop
                      slot="end"
                      class="crop"
                      [url]="thumb(item.photoId)"
                      [box]="item.box"
                      [label]="'Where it was seen in photo ' + photoNumber(item.photoId)"
                    />
                    <ion-label class="ion-text-wrap">
                      <h3>{{ i + 1 }}. {{ title(item) }}</h3>
                      <p>
                        {{ wallName(item.wallId, job.input.geometry) }} · {{ sure(item.score) }} confidence
                      </p>
                      @if (item.anotherRoom) {
                        <p>Probably in another room (seen through a doorway).</p>
                      }
                      @if (item.isBox) {
                        <p>{{ boxNote }}</p>
                      }
                      <ion-button
                        size="small"
                        fill="outline"
                        [attr.aria-label]="
                          (jobs.choices()?.items?.has(item.id) ? 'Remove ' : 'Put back ') +
                          (i + 1) +
                          '. ' +
                          title(item)
                        "
                        (click)="jobs.keep(item, !jobs.choices()?.items?.has(item.id))"
                      >
                        {{ jobs.choices()?.items?.has(item.id) ? 'Remove' : 'Put back' }}
                      </ion-button>
                    </ion-label>
                  </ion-item>
                  @if (jobs.choices()?.items?.has(item.id) && models(item).length > 1) {
                    <ion-item lines="full">
                      <ion-select
                        [label]="'Model for item ' + (i + 1)"
                        labelPlacement="floating"
                        interface="action-sheet"
                        [value]="jobs.choices()?.items?.get(item.id)"
                        (ionChange)="jobs.swap(item, $event.detail.value)"
                      >
                        @for (modelId of models(item); track modelId) {
                          <ion-select-option [value]="modelId">{{ modelName(modelId) }}</ion-select-option>
                        }
                      </ion-select>
                    </ion-item>
                  }
                }
              </ion-list>
              @if (proposal.openings.length > 0) {
                <div class="group-head">
                  <h2>Doors and windows</h2>
                  @if (proposal.openings.length > 1) {
                    <span>
                      <ion-button size="small" fill="clear" (click)="jobs.keepAll('openings', true)"
                        >Tick all</ion-button
                      >
                      <ion-button size="small" fill="clear" (click)="jobs.keepAll('openings', false)"
                        >Untick all</ion-button
                      >
                    </span>
                  }
                </div>
                <ion-list lines="full" aria-label="Doors and windows found">
                  @for (opening of proposal.openings; track opening.id) {
                    <ion-item
                      [id]="'found-opening-' + opening.id"
                      [class.found--off]="!jobs.choices()?.openings?.has(opening.id)"
                      [class.found--picked]="picked()?.kind === 'opening' && picked()?.id === opening.id"
                    >
                      <ion-checkbox
                        slot="start"
                        [checked]="!!jobs.choices()?.openings?.has(opening.id)"
                        (ionChange)="jobs.keepOpening(opening.id, $event.detail.checked)"
                        [attr.aria-label]="
                          openingTitle(opening) + ' on ' + wallName(opening.wallId, job.input.geometry)
                        "
                      />
                      <sc-photo-crop
                        slot="end"
                        class="crop"
                        [url]="thumb(opening.photoId)"
                        [box]="opening.box"
                        [label]="'Where it was seen in photo ' + photoNumber(opening.photoId)"
                      />
                      <ion-label class="ion-text-wrap">
                        <h3>{{ openingTitle(opening) }}</h3>
                        <p>
                          {{ wallName(opening.wallId, job.input.geometry) }} ·
                          {{ length(opening.widthMm) }} wide
                        </p>
                        @if (opening.behindCurtains) {
                          <p>{{ curtainsNote }}</p>
                        }
                        <ion-button
                          size="small"
                          fill="outline"
                          [attr.aria-label]="
                            (jobs.choices()?.openings?.has(opening.id) ? 'Remove ' : 'Put back ') +
                            openingTitle(opening) +
                            ' on ' +
                            wallName(opening.wallId, job.input.geometry)
                          "
                          (click)="jobs.keepOpening(opening.id, !jobs.choices()?.openings?.has(opening.id))"
                        >
                          {{ jobs.choices()?.openings?.has(opening.id) ? 'Remove' : 'Put back' }}
                        </ion-button>
                      </ion-label>
                    </ion-item>
                  }
                </ion-list>
              }
              @if (proposal.notInCatalogue.length > 0) {
                <p class="muted">
                  Also seen, but not in the catalogue: {{ missing(proposal.notInCatalogue) }}.
                </p>
              }
              @if (jobs.errorCode() === 'design_not_empty') {
                <sc-alert tone="info">
                  @if (photos.projectType() === 'house') {
                    The current state already has furniture. Replace it with the furniture from your photos?
                    Versions of a house cover every room, so they are made in the house editor.
                  } @else {
                    The current state already has furniture. Put the furniture from your photos in a new
                    design, or replace it?
                  }
                </sc-alert>
                @if (photos.projectType() !== 'house') {
                  <ion-button expand="block" [disabled]="jobs.busy()" (click)="accept('new-design')"
                    >New design</ion-button
                  >
                }
                <ion-button
                  expand="block"
                  fill="outline"
                  [disabled]="jobs.busy()"
                  (click)="accept('replace-current')"
                  >Replace furniture</ion-button
                >
              } @else {
                <ion-button expand="block" [disabled]="jobs.busy()" (click)="accept('current')"
                  >Save and open in 3D</ion-button
                >
                <ion-button expand="block" fill="outline" (click)="changePhotos()">Start again</ion-button>
              }
            </section>
          } @else {
            <section aria-labelledby="ended-title">
              <h1 id="ended-title">{{ endedTitle() }}</h1>
              @if (job.errorCode) {
                <p>{{ jobError(job.errorCode) }}</p>
              }
              <ion-button expand="block" (click)="changePhotos()">Start again</ion-button>
            </section>
          }
        }
      } @else {
        <p class="muted" role="status">Loading room…</p>
      }
      <!-- Browser fallback for the camera (ionic serve); on Android the camera plugin is used. -->
      <input
        #picker
        class="visually-hidden"
        type="file"
        [accept]="fileTypes"
        tabindex="-1"
        aria-hidden="true"
        (change)="onPicked(picker)"
      />
      <sc-photo-tutorial-sheet />
      <sc-photo-consent-sheet />
    </ion-content>
  `,
})
export class RoomFromPhotosPage {
  /** Route parameter (component input binding). */
  readonly id = input.required<string>();

  protected readonly photos = inject(RoomPhotosStore);
  protected readonly jobs = inject(ReconstructionStore);
  protected readonly capture = inject(PhotoCapture);
  private readonly projects = inject(ProjectsApi);
  private readonly reconstructions = inject(ReconstructionApi);
  private readonly auth = inject(AuthService);
  private readonly alerts = inject(AlertController);
  private readonly router = inject(Router);
  protected readonly tutorial = viewChild.required(PhotoTutorialSheet);
  private readonly consent = viewChild.required(PhotoConsentSheet);
  private readonly picker = viewChild<ElementRef<HTMLInputElement>>('picker');

  protected readonly fileTypes = PHOTO_RULES.accept;
  protected readonly enabled = signal(true);
  protected readonly stage = signal<'size' | 'capture'>('size');
  protected readonly shape = signal<Shape>('walls');
  protected readonly editor = new ShapeEditor();
  protected readonly shapeChoice = computed(() =>
    this.shape() === 'current' ? 'current' : this.editor.customised() ? 'custom' : this.editor.preset(),
  );
  protected readonly featureOpen = signal(false);
  protected readonly featureWall = signal(0);
  protected readonly featureKind = signal<'recess' | 'box-out'>('box-out');
  protected readonly featureOffset = signal(0);
  protected readonly featureWidth = signal(600);
  protected readonly featureDepth = signal(400);
  protected readonly featureError = signal<string | null>(null);
  protected readonly ceilingMm = signal(2500);
  /** The wall the person is photographing now; null before choosing, and after every wall has a photo. */
  protected readonly facing = signal<string | null>(null);
  /** One photo per wall (the latest), plus walls deliberately skipped. */
  protected readonly shots = signal<ReadonlyMap<string, PhotoResponse>>(new Map());
  private readonly skipped = signal<ReadonlySet<string>>(new Set());
  protected readonly extras = signal<readonly Shot[]>([]);
  protected readonly extraWall = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly problem = signal<string | null>(null);
  /** Where a gallery or browser file goes: a wall, as a close-up or not. */
  private pickTarget: { wallId: string; extra: boolean; replacing: string | null } | null = null;
  private lastRefresh = 0;

  protected readonly hasPlan = computed(() => (this.photos.room()?.geometry.corners.length ?? 0) >= 3);
  protected readonly plan = computed((): RoomGeometry => {
    const room = this.photos.room();
    return this.shape() === 'current' && room ? room.geometry : this.editor.geometry(this.ceilingMm());
  });
  protected readonly walls = computed(() => this.plan().walls.map((w) => w.id));
  protected readonly wallOptions = computed(() =>
    [...wallLabels(this.plan())].map(([id, label]) => ({ id, label })),
  );
  protected readonly allShots = computed((): Shot[] => [
    ...[...this.shots()].map(([wallId, photo]) => ({ wallId, photo })),
    ...this.extras(),
  ]);
  protected readonly captureTitle = computed(() => {
    const facing = this.facing();
    if (facing) return `Photograph ${this.wallName(facing)}`;
    return this.shots().size === 0 ? 'Photos of each wall' : 'Every wall done';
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
    // The room's plan fills in the walls when its corners are right angles; otherwise it is kept as drawn.
    let loadedRoom: string | null = null;
    effect(() => {
      const room = this.photos.room();
      if (!room || room.id === loadedRoom) return;
      loadedRoom = room.id;
      untracked(() => {
        this.ceilingMm.set(room.ceilingHeightMm);
        if (this.hasPlan() && !this.editor.startFrom(room.geometry)) this.shape.set('current');
      });
    });
    // A different shape can mean different walls: drop photos of walls that no longer exist.
    effect(() => {
      const walls = new Set(this.walls());
      untracked(() => this.pruneShots(walls));
    });
    void this.reconstructions.capabilities().then(
      (c) => this.enabled.set(c.enabled),
      () => undefined,
    );
    afterNextRender(() => this.tutorial().show(false));
  }

  /** The thumbnail a found thing's crop is drawn from (ADR-125). */
  protected thumb(photoId: string): string | null {
    return this.media(this.photos.photos().find((p) => p.id === photoId)?.thumbnailUrl);
  }

  protected readonly picked = signal<PlanPick | null>(null);

  /** Something tapped on the review's plan: mark its row and scroll it into view. */
  protected onPick(pick: PlanPick): void {
    this.picked.set(pick);
    queueMicrotask(() =>
      document
        .getElementById(`found-${pick.kind}-${pick.id}`)
        ?.scrollIntoView({ block: 'center', behavior: 'smooth' }),
    );
  }

  protected media(path: string | null | undefined): string | null {
    return this.projects.mediaUrl(path);
  }

  protected wallName(wallId: string, geometry: RoomGeometry = this.plan()): string {
    return wallLabels(geometry).get(wallId) ?? 'a wall';
  }

  protected isExtra(shot: Shot): boolean {
    return this.extras().includes(shot);
  }

  protected shootExtra(): Promise<void> {
    const wallId = this.extraWall();
    return wallId ? this.shoot(wallId, true) : Promise.resolve();
  }

  protected skip(wallId: string): void {
    this.skipped.update((s) => new Set(s).add(wallId));
    this.advance(wallId);
  }

  /** Camera on Android; a file input in a browser (ionic serve). */
  protected async shoot(wallId: string, extra = false, replacing: string | null = null): Promise<void> {
    if (!(await this.ensureConsent())) return;
    if (!this.capture.native) {
      this.pickTarget = { wallId, extra, replacing };
      this.picker()?.nativeElement.click();
      return;
    }
    try {
      const file = await this.capture.takePhoto();
      if (file) await this.upload(file, wallId, extra, replacing);
    } catch {
      this.problem.set("The camera couldn't take a photo. You can choose one from the gallery instead.");
    }
  }

  protected async fromGallery(wallId: string): Promise<void> {
    if (!(await this.ensureConsent())) return;
    if (!this.capture.native) {
      this.pickTarget = { wallId, extra: false, replacing: null };
      this.picker()?.nativeElement.click();
      return;
    }
    const [file] = await this.capture.chooseFromGallery(1);
    if (file) await this.upload(file, wallId, false, null);
  }

  protected onPicked(input: HTMLInputElement): void {
    const file = input.files?.[0];
    input.value = '';
    const target = this.pickTarget;
    this.pickTarget = null;
    if (file && target) void this.upload(file, target.wallId, target.extra, target.replacing);
  }

  protected retake(shot: Shot): Promise<void> {
    return this.shoot(shot.wallId, this.isExtra(shot), shot.photo.id);
  }

  /**
   * A photo taken by mistake: deleted for good (from the room too), after asking. A wall's own photo leaves that wall
   * waiting for a photo again, so it can be retaken or skipped.
   */
  protected async remove(shot: Shot): Promise<void> {
    const alert = await this.alerts.create({
      header: 'Delete this photo?',
      message: 'The photo is deleted permanently, from this room too.',
      buttons: [
        { text: 'Cancel', role: 'cancel' },
        { text: 'Delete', role: 'destructive' },
      ],
    });
    await alert.present();
    const { role } = await alert.onDidDismiss();
    if (role !== 'destructive') return;
    const extra = this.isExtra(shot);
    if (!(await this.photos.remove(shot.photo.id))) {
      this.problem.set(`Couldn't delete the photo: ${this.photos.error() ?? 'please try again.'}`);
      return;
    }
    if (extra) {
      this.extras.update((list) => list.filter((s) => s.photo.id !== shot.photo.id));
    } else {
      this.shots.update((m) => {
        const next = new Map(m);
        next.delete(shot.wallId);
        return next;
      });
      if (!this.facing()) this.facing.set(shot.wallId);
    }
  }

  /** Retake from the photo check: replaces that photo (or adds one for a wall without), then checks again. */
  protected async retakeFor(advice: CheckAdvice): Promise<void> {
    if (!advice.wallId) return;
    this.restoreShots();
    const before = this.allShots().length;
    const replaced = advice.photoId ? this.allShots().find((s) => s.photo.id === advice.photoId) : undefined;
    await this.shoot(advice.wallId, replaced ? this.isExtra(replaced) : false, advice.photoId ?? null);
    const changed = advice.photoId
      ? !this.allShots().some((s) => s.photo.id === advice.photoId)
      : this.allShots().length > before;
    if (changed) {
      this.jobs.reset();
      await this.start();
    }
  }

  protected async start(): Promise<void> {
    if (!(await this.ensureConsent())) return;
    const shape = this.shape();
    await this.jobs.start({
      shape: {
        kind: shape,
        lengthMm: null,
        widthMm: null,
        walls: shape === 'walls' ? this.editor.request() : null,
      },
      ceilingHeightMm: this.ceilingMm(),
      photos: this.allShots().map((s) => ({ photoId: s.photo.id, wallId: s.wallId })),
    });
  }

  protected changePhotos(): void {
    this.restoreShots();
    this.jobs.reset();
    this.stage.set('capture');
  }

  protected async accept(target: AcceptTarget): Promise<void> {
    const result = await this.jobs.accept(target);
    if (result) {
      rememberTutorialSeen(true);
      await this.router.navigate(['/designs', result.designId]);
    }
  }

  /** A photo's number as the job lists them (1 for the first). */
  protected photoNumber(photoId: string): number | null {
    const index = this.jobs.job()?.input.photos.findIndex((p) => p.photoId === photoId) ?? -1;
    return index >= 0 ? index + 1 : null;
  }

  protected advise(advice: CheckAdvice): string {
    const geometry = this.jobs.job()?.input.geometry ?? this.plan();
    return adviceText(advice, {
      photoNumber: (id) => this.photoNumber(id),
      wallLabel: (id) => this.wallName(id, geometry),
    });
  }

  protected readonly title = itemTitle;
  protected readonly boxNote = BOX_NOTE;
  protected readonly openingTitle = openingTitle;
  protected readonly curtainsNote = CURTAINS_NOTE;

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

  protected imageFailed(): void {
    const now = Date.now();
    if (now - this.lastRefresh < 30_000) return;
    this.lastRefresh = now;
    void this.photos.refreshPhotos().then(() => {
      const fresh = new Map(this.photos.photos().map((p) => [p.id, p]));
      this.shots.update((m) => new Map([...m].map(([wall, photo]) => [wall, fresh.get(photo.id) ?? photo])));
      this.extras.update((list) => list.map((s) => ({ ...s, photo: fresh.get(s.photo.id) ?? s.photo })));
    });
  }

  private async ensureConsent(): Promise<boolean> {
    return hasPhotoConsent(this.auth.user()) || (await this.consent().ask());
  }

  /** Uploads one photo through the hardened pipeline and files it under its wall. */
  private async upload(file: File, wallId: string, extra: boolean, replacing: string | null): Promise<void> {
    const roomId = this.photos.room()?.id;
    const precheck = photoProblem(file);
    if (!roomId || precheck) {
      this.problem.set(precheck);
      return;
    }
    this.busy.set(true);
    this.problem.set(null);
    try {
      const done = await lastValueFrom(
        this.projects.uploadPhoto(roomId, file, file.name).pipe(filter((e) => e.kind === 'done')),
      );
      const photo = done.photo;
      if (extra) {
        this.extras.update((list) => [...list.filter((s) => s.photo.id !== replacing), { photo, wallId }]);
      } else {
        this.shots.update((m) => new Map(m).set(wallId, photo));
        this.skipped.update((s) => {
          const next = new Set(s);
          next.delete(wallId);
          return next;
        });
        if (!replacing) this.advance(wallId);
      }
      void this.photos.refreshPhotos();
    } catch (e) {
      this.problem.set(`Couldn't upload the photo: ${ApiError.from(e).userMessage}`);
    } finally {
      this.busy.set(false);
    }
  }

  protected chooseShape(choice: string): void {
    if (choice === 'current') {
      this.shape.set('current');
      return;
    }
    this.shape.set('walls');
    const corners = this.editor.geometry(this.ceilingMm()).corners;
    const span = (values: number[]) => Math.round((Math.max(...values) - Math.min(...values)) / 10) * 10;
    const [lengthMm, widthMm] = [span(corners.map((c) => c.x)), span(corners.map((c) => c.y))];
    if (choice === 'rectangle') this.editor.startRectangle(lengthMm, widthMm);
    if (choice === 'l-shape') this.editor.startLShape(Math.max(lengthMm, 3000), Math.max(widthMm, 3000));
  }

  protected addFeature(): void {
    const error = this.editor.addFeature(this.featureWall(), {
      kind: this.featureKind(),
      offsetMm: this.featureOffset(),
      widthMm: this.featureWidth(),
      depthMm: this.featureDepth(),
    });
    this.featureError.set(error);
  }

  /** "Turn right": the next wall without a photo, or the close-up step once every wall is done or skipped. Walls
   * too short to photograph (the sides of a recess or box-out) show in their neighbours' photos, so they are passed
   * over; tapping one on the plan still photographs it. */
  private advance(from: string): void {
    const short = this.plan()
      .walls.map((w) => w.id)
      .filter((id) => this.wallLengthMm(id) < MIN_PHOTOGRAPHED_WALL_MM);
    const done = new Set([...this.shots().keys(), ...this.skipped(), ...short]);
    const next = nextWall(this.walls(), from, done);
    this.facing.set(next);
    if (!next) this.extraWall.set(this.extraWall() ?? this.walls()[0] ?? null);
  }

  private wallLengthMm(wallId: string): number {
    const plan = this.plan();
    const wall = plan.walls.find((w) => w.id === wallId);
    const from = plan.corners.find((c) => c.id === wall?.from);
    const to = plan.corners.find((c) => c.id === wall?.to);
    return from && to ? Math.hypot(to.x - from.x, to.y - from.y) : 0;
  }

  private pruneShots(walls: ReadonlySet<string>): void {
    const shots = [...this.shots()].filter(([wall]) => walls.has(wall));
    if (shots.length !== this.shots().size) this.shots.set(new Map(shots));
    const extras = this.extras().filter((s) => walls.has(s.wallId));
    if (extras.length !== this.extras().length) this.extras.set(extras);
    const facing = this.facing();
    if (facing && !walls.has(facing)) this.facing.set(null);
    const extraWall = this.extraWall();
    if (extraWall && !walls.has(extraWall)) this.extraWall.set(null);
  }

  /** Back from a job: its photos become the capture list again (the first per wall, the rest as close-ups). */
  private restoreShots(): void {
    const job = this.jobs.job();
    if (!job || this.allShots().length > 0) return;
    const byId = new Map(this.photos.photos().map((p) => [p.id, p]));
    const shots = new Map<string, PhotoResponse>();
    const extras: Shot[] = [];
    for (const { photoId, wallId } of job.input.photos) {
      const photo = byId.get(photoId);
      if (!photo) continue;
      if (shots.has(wallId)) extras.push({ photo, wallId });
      else shots.set(wallId, photo);
    }
    this.shots.set(shots);
    this.extras.set(extras);
    this.facing.set(null);
  }
}
