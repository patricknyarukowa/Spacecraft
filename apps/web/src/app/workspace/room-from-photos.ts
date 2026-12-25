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
import { LucideTrash2 } from '@lucide/angular';
import { Router, RouterLink } from '@angular/router';
import { formatLength } from '@spacecraft/planner/engine';
import { LengthField } from '@spacecraft/planner/floorplan';
import {
  JOB_ERROR_TEXT,
  PhotoCropComponent,
  ProposalPlanComponent,
  ReconstructionApi,
  ReconstructionStore,
  adviceText,
  confidence,
  labelText,
  progressText,
  rememberTutorialSeen,
  shouldShowTutorial,
  ShapeEditor,
  wallLabels,
  itemTitle,
  openingTitle,
  BOX_NOTE,
  CURTAINS_NOTE,
  type AcceptTarget,
  type PlanPick,
} from '@spacecraft/projects/reconstruction';
import { PHOTO_RULES, ProjectsApi, RoomPhotosStore, hasPhotoConsent } from '@spacecraft/projects/state';
import { AuthService } from '@spacecraft/shared/data-access';
import type { PhotoResponse, ProposedItem, RoomGeometry } from '@spacecraft/shared/models';
import { Alert, Button, ConfirmDialog, Input } from '@spacecraft/shared/ui';
import { PhotoConsent } from './photo-consent';
import { PhotoTutorial } from './photo-tutorial';
import { PROJECTS_STEP, PathBar, type PathStep } from './path-bar';

/** `walls`: typed wall by wall from a rectangle or an L, with recesses and box-outs (ADR-120); `current`: the saved plan. */
type Shape = 'walls' | 'current';

/**
 * Create a 3D room from photos (PLAN section 15.1, web): room size, photos and their walls, the photo check, finding
 * furniture, then the review. Accepting saves the floor plan, photo walls and furniture and opens the planner.
 */
@Component({
  selector: 'sc-room-from-photos',
  imports: [
    PathBar,
    RouterLink,
    Alert,
    Button,
    ConfirmDialog,
    Input,
    LengthField,
    LucideTrash2,
    PhotoConsent,
    PhotoTutorial,
    PhotoCropComponent,
    ProposalPlanComponent,
  ],
  providers: [RoomPhotosStore, ReconstructionStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./projects-page.scss', './room-photos.scss', './room-from-photos.scss'],
  template: `
    <sc-path-bar [steps]="path()" />
    <div class="sc-container page">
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
        @if (photos.error(); as error) {
          <sc-alert tone="danger">{{ error }}</sc-alert>
        }

        @if (!jobs.job()) {
          <!-- 1. Room size -->
          <section class="step" aria-labelledby="size-title">
            <h2 id="size-title">1. Room shape and size</h2>
            <p class="sc-muted">
              Measure each wall along the floor. Corners are right angles; for slanted walls, draw the room in
              the floor-plan editor and keep that plan.
            </p>
            <fieldset class="choices">
              <legend class="visually-hidden">Room shape</legend>
              <label class="choice">
                <input
                  type="radio"
                  name="shape"
                  value="rectangle"
                  [checked]="shape() === 'walls' && !editor.customised() && editor.preset() === 'rectangle'"
                  (change)="useRectangle()"
                />
                <span><strong>Rectangle</strong><br /><span class="sc-muted small">Four walls.</span></span>
              </label>
              <label class="choice">
                <input
                  type="radio"
                  name="shape"
                  value="l-shape"
                  [checked]="shape() === 'walls' && !editor.customised() && editor.preset() === 'l-shape'"
                  (change)="useLShape()"
                />
                <span
                  ><strong>L-shape</strong><br /><span class="sc-muted small"
                    >Six walls, one corner missing.</span
                  ></span
                >
              </label>
              @if (editor.customised()) {
                <label class="choice">
                  <input
                    type="radio"
                    name="shape"
                    value="custom"
                    [checked]="shape() === 'walls'"
                    (change)="shape.set('walls')"
                  />
                  <span
                    ><strong>Your shape</strong><br /><span class="sc-muted small"
                      >With your recesses and box-outs.</span
                    ></span
                  >
                </label>
              }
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
            @if (shape() === 'walls') {
              <div class="walls-layout">
                <sc-proposal-plan
                  [geometry]="plan()"
                  [highlightWall]="focusWall()"
                  label="Room shape with walls numbered 1 to {{ plan().walls.length }}"
                />
                <div class="shape">
                  <ul class="wall-lengths" aria-label="Wall lengths">
                    @for (row of editor.rows(); track row.index) {
                      <li (focusin)="focusWall.set('w' + (row.index + 1))">
                        @if (row.workedOut) {
                          <span class="wall-lengths__fixed">
                            <strong>{{ row.name }}</strong>
                            <span>{{ editor.length(row.lengthMm) }}</span>
                            <span class="sc-muted small">worked out</span>
                          </span>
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
                  <p class="sc-muted small">{{ editor.workedOutNote() }}</p>
                  @for (problem of editor.problems(); track problem.message) {
                    <sc-alert tone="danger">{{ problem.message }}</sc-alert>
                  }
                  <details
                    class="feature"
                    [open]="featureOpen()"
                    (toggle)="featureOpen.set($any($event.target).open)"
                  >
                    <summary>Add a recess or box-out</summary>
                    <div class="feature__form">
                      <label class="sc-field">
                        <span class="sc-field__label">Wall</span>
                        <select scInput (change)="featureWall.set(+$any($event.target).value)">
                          @for (row of editor.rows(); track row.index) {
                            <option [value]="row.index" [selected]="featureWall() === row.index">
                              {{ row.name }} ({{ editor.length(row.lengthMm) }})
                            </option>
                          }
                        </select>
                      </label>
                      <fieldset class="choices">
                        <legend class="sc-field__label">Kind</legend>
                        <label class="choice">
                          <input
                            type="radio"
                            name="feature-kind"
                            [checked]="featureKind() === 'box-out'"
                            (change)="featureKind.set('box-out')"
                          />
                          <span
                            ><strong>Box-out</strong><br /><span class="sc-muted small"
                              >The wall comes into the room, like a boxed-in pipe or column.</span
                            ></span
                          >
                        </label>
                        <label class="choice">
                          <input
                            type="radio"
                            name="feature-kind"
                            [checked]="featureKind() === 'recess'"
                            (change)="featureKind.set('recess')"
                          />
                          <span
                            ><strong>Recess</strong><br /><span class="sc-muted small"
                              >The wall goes back, like an alcove or a recessed doorway.</span
                            ></span
                          >
                        </label>
                      </fieldset>
                      <div class="sizes">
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
                      </div>
                      <p class="sc-muted small">
                        Walls are numbered round the room; each starts at the corner with the same number on
                        the plan.
                      </p>
                      @if (featureError(); as error) {
                        <sc-alert tone="danger">{{ error }}</sc-alert>
                      }
                      <div class="step-actions">
                        <button scButton="secondary" type="button" (click)="addFeature()">
                          Add to the wall
                        </button>
                      </div>
                    </div>
                  </details>
                  <div class="step-actions">
                    <button
                      scButton="ghost"
                      type="button"
                      (click)="editor.undo()"
                      [disabled]="!editor.canUndo()"
                    >
                      Undo
                    </button>
                  </div>
                </div>
              </div>
            }
            <div class="sizes">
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
                @if (photos.photos().length > 0) {
                  <p class="sc-muted" id="pick-hint">
                    Choose the wall each photo shows. A photo without a wall isn't used.
                  </p>
                }
                <ul class="pick-list" aria-label="Photos to use" aria-describedby="pick-hint">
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
                      <span class="pick__name"
                        >Photo {{ i + 1
                        }}<span class="visually-hidden">: {{ photo.originalFileName }}</span></span
                      >
                      <select
                        scInput
                        [attr.aria-label]="'Wall shown in photo ' + (i + 1)"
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
                      <button
                        scButton="ghost"
                        size="sm"
                        type="button"
                        class="pick__delete"
                        [attr.aria-label]="'Delete photo ' + (i + 1)"
                        title="Delete this photo"
                        (click)="remove(photo)"
                      >
                        <svg lucideTrash2 aria-hidden="true"></svg>
                      </button>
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
            <a scButton="secondary" [routerLink]="['/app/projects', room.projectId]">Cancel</a>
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
                You can leave this page. The room's Photos page shows when the result is ready.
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
                <div class="review-plan">
                  <sc-proposal-plan
                    [geometry]="job.input.geometry"
                    [proposal]="proposal"
                    [choices]="jobs.choices()"
                    [interactive]="true"
                    [picked]="picked()"
                    (pickedChange)="onPick($event)"
                    label="Floor plan with the furniture, doors and windows found. Select one to find it in the list."
                  />
                  <p class="sc-muted small">Tap anything on the plan to find it in the list.</p>
                </div>
                <div>
                  <div class="group-head">
                    <h3>Furniture ({{ jobs.keptCount() }} of {{ proposal.items.length }} kept)</h3>
                    @if (proposal.items.length > 1) {
                      <span class="group-actions">
                        <button
                          scButton="ghost"
                          size="sm"
                          type="button"
                          (click)="jobs.keepAll('items', true)"
                        >
                          Tick all
                        </button>
                        <button
                          scButton="ghost"
                          size="sm"
                          type="button"
                          (click)="jobs.keepAll('items', false)"
                        >
                          Untick all
                        </button>
                      </span>
                    }
                  </div>
                  @if (proposal.items.length === 0) {
                    <p class="sc-muted">
                      No furniture was recognised. You can still add items in the planner.
                    </p>
                  }
                  <ul class="found" aria-label="Furniture found">
                    @for (item of proposal.items; track item.id; let i = $index) {
                      <li
                        class="found__item"
                        [id]="'found-item-' + item.id"
                        [class.found__item--off]="!jobs.choices()?.items?.has(item.id)"
                        [class.found__item--picked]="picked()?.kind === 'item' && picked()?.id === item.id"
                      >
                        <sc-photo-crop
                          class="crop"
                          [url]="thumb(item.photoId)"
                          [box]="item.box"
                          [label]="'Where it was seen in photo ' + photoNumber(item.photoId)"
                        />
                        <div class="found__text">
                          <label class="found__keep">
                            <input
                              type="checkbox"
                              [checked]="jobs.choices()?.items?.has(item.id)"
                              (change)="jobs.keep(item, $any($event.target).checked)"
                            />
                            <strong>{{ i + 1 }}. {{ title(item) }}</strong>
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
                          @if (item.isBox) {
                            <span class="sc-muted small">{{ boxNote }}</span>
                          } @else {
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
                          }
                          <span>
                            <button
                              scButton="ghost"
                              size="sm"
                              type="button"
                              [attr.aria-label]="
                                (jobs.choices()?.items?.has(item.id) ? 'Remove ' : 'Put back ') +
                                (i + 1) +
                                '. ' +
                                title(item)
                              "
                              (click)="jobs.keep(item, !jobs.choices()?.items?.has(item.id))"
                            >
                              {{ jobs.choices()?.items?.has(item.id) ? 'Remove' : 'Put back' }}
                            </button>
                          </span>
                        </div>
                      </li>
                    }
                  </ul>

                  @if (proposal.openings.length > 0) {
                    <div class="group-head">
                      <h3>Doors and windows</h3>
                      @if (proposal.openings.length > 1) {
                        <span class="group-actions">
                          <button
                            scButton="ghost"
                            size="sm"
                            type="button"
                            (click)="jobs.keepAll('openings', true)"
                          >
                            Tick all
                          </button>
                          <button
                            scButton="ghost"
                            size="sm"
                            type="button"
                            (click)="jobs.keepAll('openings', false)"
                          >
                            Untick all
                          </button>
                        </span>
                      }
                    </div>
                    <ul class="found" aria-label="Doors and windows found">
                      @for (opening of proposal.openings; track opening.id) {
                        <li
                          class="found__item"
                          [id]="'found-opening-' + opening.id"
                          [class.found__item--off]="!jobs.choices()?.openings?.has(opening.id)"
                          [class.found__item--picked]="
                            picked()?.kind === 'opening' && picked()?.id === opening.id
                          "
                        >
                          <sc-photo-crop
                            class="crop"
                            [url]="thumb(opening.photoId)"
                            [box]="opening.box"
                            [label]="'Where it was seen in photo ' + photoNumber(opening.photoId)"
                          />
                          <div class="found__text">
                            <label class="found__keep">
                              <input
                                type="checkbox"
                                [checked]="jobs.choices()?.openings?.has(opening.id)"
                                (change)="jobs.keepOpening(opening.id, $any($event.target).checked)"
                              />
                              <strong>{{ openingTitle(opening) }}</strong>
                            </label>
                            <span class="sc-muted small">
                              {{ wallName(job.input.geometry, opening.wallId) }} ·
                              {{ length(opening.widthMm) }} wide
                            </span>
                            @if (opening.behindCurtains) {
                              <span class="sc-muted small">{{ curtainsNote }}</span>
                            }
                            <span>
                              <button
                                scButton="ghost"
                                size="sm"
                                type="button"
                                [attr.aria-label]="
                                  (jobs.choices()?.openings?.has(opening.id) ? 'Remove ' : 'Put back ') +
                                  openingTitle(opening) +
                                  ' on ' +
                                  wallName(job.input.geometry, opening.wallId)
                                "
                                (click)="
                                  jobs.keepOpening(opening.id, !jobs.choices()?.openings?.has(opening.id))
                                "
                              >
                                {{ jobs.choices()?.openings?.has(opening.id) ? 'Remove' : 'Put back' }}
                              </button>
                            </span>
                          </div>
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
              @if (job.input.shapeKind !== 'current' && hasPlan()) {
                <sc-alert tone="info"
                  >Saving replaces the room's floor plan with the {{ job.input.geometry.walls.length }}-wall
                  shape you entered.</sc-alert
                >
              }
              @if (jobs.errorCode() === 'design_not_empty') {
                <sc-alert tone="info">
                  @if (photos.projectType() === 'house') {
                    The current state already has furniture. Replace it with the furniture from your photos?
                    Versions of a house cover every room, so they are made in the house editor.
                  } @else {
                    The current state already has furniture. Put the furniture from your photos in a new
                    design called “From photos”, or replace the current state's furniture?
                  }
                  <span class="choice-buttons">
                    @if (photos.projectType() !== 'house') {
                      <button
                        scButton
                        size="sm"
                        type="button"
                        [disabled]="jobs.busy()"
                        (click)="accept('new-design')"
                      >
                        New design
                      </button>
                    }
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
    <sc-confirm-dialog #confirmDelete heading="Delete this photo?" confirmLabel="Delete photo" tone="danger">
      <p>The photo is deleted permanently, from this room too.</p>
    </sc-confirm-dialog>
  `,
})
export class RoomFromPhotos {
  /** Route parameter (component input binding). */
  readonly id = input.required<string>();

  protected readonly photos = inject(RoomPhotosStore);
  protected readonly path = computed<PathStep[]>(() => {
    const room = this.photos.room();
    if (!room) return [PROJECTS_STEP, { kind: 'from-photos', label: '3D room from photos' }];
    return [
      PROJECTS_STEP,
      {
        kind: 'project',
        label: this.photos.projectName() ?? 'Project',
        link: ['/app/projects', room.projectId],
      },
      { kind: 'room', label: room.name },
      { kind: 'from-photos', label: '3D room from photos' },
    ];
  });
  protected readonly jobs = inject(ReconstructionStore);
  private readonly projects = inject(ProjectsApi);
  private readonly reconstructions = inject(ReconstructionApi);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  protected readonly tutorial = viewChild.required<PhotoTutorial>('tutorial');
  private readonly consent = viewChild.required<PhotoConsent>('consent');
  private readonly confirmDelete = viewChild.required<ConfirmDialog>('confirmDelete');

  protected readonly fileTypes = PHOTO_RULES.accept;
  protected readonly enabled = signal(true);
  protected readonly shape = signal<Shape>('walls');
  protected readonly editor = new ShapeEditor();
  protected readonly ceilingMm = signal(2500);
  protected readonly featureOpen = signal(false);
  protected readonly featureWall = signal(0);
  protected readonly featureKind = signal<'recess' | 'box-out'>('box-out');
  protected readonly featureOffset = signal(0);
  protected readonly featureWidth = signal(600);
  protected readonly featureDepth = signal(400);
  protected readonly featureError = signal<string | null>(null);
  /** Photo id -> the wall it shows, in the order chosen. A photo without a wall isn't used. */
  protected readonly chosen = signal<ReadonlyMap<string, string>>(new Map());
  protected readonly focusWall = signal<string | null>(null);
  private lastRefresh = 0;

  protected readonly hasPlan = computed(() => (this.photos.room()?.geometry.corners.length ?? 0) >= 3);
  protected readonly plan = computed((): RoomGeometry => {
    const room = this.photos.room();
    return this.shape() === 'current' && room ? room.geometry : this.editor.geometry(this.ceilingMm());
  });
  protected readonly wallOptions = computed(() =>
    [...wallLabels(this.plan())].map(([id, label]) => ({ id, label })),
  );
  protected readonly startProblem = computed(() => {
    const picked = [...this.chosen().entries()];
    if (this.shape() === 'walls' && !this.editor.valid()) return 'Fix the room shape first.';
    if (picked.length === 0) return 'Choose the wall shown in at least one photo.';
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
    // Defaults from the room once it loads: its ceiling, and its plan's walls when its corners are right angles
    // (otherwise its plan is kept as drawn).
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
        if ([...chosen.values()].some((w) => !walls.has(w))) {
          this.chosen.set(new Map([...chosen].filter(([, wall]) => walls.has(wall))));
        }
      });
    });
    // A photo already tagged with a wall of this plan (on the room page) starts with that wall, once.
    const offered = new Set<string>();
    effect(() => {
      const photos = this.photos.photos();
      const walls = new Set(this.plan().walls.map((w) => w.id));
      untracked(() => {
        const next = new Map(this.chosen());
        for (const photo of photos) {
          if (offered.has(photo.id)) continue;
          offered.add(photo.id);
          if (photo.wallTag && walls.has(photo.wallTag) && !next.has(photo.id))
            next.set(photo.id, photo.wallTag);
        }
        if (next.size !== this.chosen().size) this.chosen.set(next);
      });
    });
  }

  /** Uploads stop when the page goes, which the idle warning has to say. */
  hasUnsavedChanges(): boolean {
    return this.photos.pending().length > 0;
  }

  protected media(path: string | null | undefined): string | null {
    return this.projects.mediaUrl(path);
  }

  /** A wall chosen for a photo uses it; "Which wall?" leaves it out. */
  protected assign(photo: PhotoResponse, wallId: string): void {
    const next = new Map(this.chosen());
    if (wallId) next.set(photo.id, wallId);
    else next.delete(photo.id);
    this.chosen.set(next);
    this.focusWall.set(wallId || null);
  }

  /** A photo uploaded by mistake: deleted for good (from the room too), after asking. */
  protected async remove(photo: PhotoResponse): Promise<void> {
    if (!(await this.confirmDelete().ask())) return;
    if (await this.photos.remove(photo.id)) {
      const next = new Map(this.chosen());
      next.delete(photo.id);
      this.chosen.set(next);
    }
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
        lengthMm: null,
        widthMm: null,
        walls: shape === 'walls' ? this.editor.request() : null,
      },
      ceilingHeightMm: this.ceilingMm(),
      photos: [...this.chosen()].map(([photoId, wallId]) => ({ photoId, wallId })),
    });
  }

  protected useRectangle(): void {
    const size = this.extent();
    this.editor.startRectangle(size.lengthMm, size.widthMm);
    this.shape.set('walls');
  }

  protected useLShape(): void {
    const size = this.extent();
    this.editor.startLShape(Math.max(size.lengthMm, 3000), Math.max(size.widthMm, 3000));
    this.shape.set('walls');
  }

  protected addFeature(): void {
    const error = this.editor.addFeature(this.featureWall(), {
      kind: this.featureKind(),
      offsetMm: this.featureOffset(),
      widthMm: this.featureWidth(),
      depthMm: this.featureDepth(),
    });
    this.featureError.set(error);
    if (!error) this.focusWall.set(`w${this.featureWall() + 1}`);
  }

  /** The current shape's overall length and width, to start a new preset at a similar size. */
  private extent(): { lengthMm: number; widthMm: number } {
    const corners = this.editor.geometry(this.ceilingMm()).corners;
    const span = (values: number[]) => Math.round((Math.max(...values) - Math.min(...values)) / 10) * 10;
    return { lengthMm: span(corners.map((c) => c.x)), widthMm: span(corners.map((c) => c.y)) };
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

  /**
   * Shows the part of the user's own photo where the item was seen, by sizing and offsetting the signed photo URL as a
   * CSS background (no canvas, so nothing is copied out of the image).
   */
  /** The thumbnail a found thing's crop is drawn from (ADR-125). */
  protected thumb(photoId: string): string | null {
    return this.media(this.photos.photos().find((p) => p.id === photoId)?.thumbnailUrl);
  }

  protected readonly picked = signal<PlanPick | null>(null);

  /** Something tapped on the review's plan: mark its row and bring it into view. */
  protected onPick(pick: PlanPick): void {
    this.picked.set(pick);
    queueMicrotask(() =>
      document
        .getElementById(`found-${pick.kind}-${pick.id}`)
        ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }),
    );
  }

  protected imageFailed(): void {
    const now = Date.now();
    if (now - this.lastRefresh < 30_000) return;
    this.lastRefresh = now;
    void this.photos.refreshPhotos();
  }
}
