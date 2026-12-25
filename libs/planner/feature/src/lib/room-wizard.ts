import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnInit,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import {
  LucideArrowLeft,
  LucideArrowRight,
  LucideRotateCcw,
  LucideRotateCw,
  LucideShuffle,
} from '@lucide/angular';
import {
  DOOR_POSITIONS,
  type DoorPosition,
  type LengthUnits,
  WIZARD_LEVELS,
  WIZARD_LOOKS,
  WIZARD_ROOM_NAMES,
  WIZARD_ROOM_TYPES,
  WIZARD_SIZE_LIMITS,
  type RoomShape,
  type WizardLevel,
  type WizardRoomType,
  defaultWizardOpenings,
  floorAreaM2,
  seedCatalogue,
  wizardCatalogue,
  wizardDesign,
  wizardOutline,
  wizardRoom,
} from '@spacecraft/planner/engine';
import { LengthField } from '@spacecraft/planner/floorplan';
import { ProjectsApi } from '@spacecraft/projects/state';
import type { CatalogueItemResponse, RoomGeometry, SceneDocument } from '@spacecraft/shared/models';
import { Alert, Button, FormField, Input } from '@spacecraft/shared/ui';
import { DesignView3d } from './design-view-3d';
import { FURNISH_ROOMS } from './furnish-rooms.generated';
import { PLANNER_ASSET_BASE } from './furnish-panel';
import { SHAPE_TILES } from './room-panel';

/** What the wizard made: a named room, its shape, and its first design. */
export interface WizardResult {
  readonly name: string;
  readonly roomType: WizardRoomType;
  readonly geometry: RoomGeometry;
  readonly scene: SceneDocument;
}

/**
 * Where the wizard runs: a new single-room project, a new room of a house, or the open room in the planner, whose
 * shape, finishes and furniture it replaces.
 */
export type WizardPurpose = 'project' | 'room' | 'replace';

const STEPS = ['type', 'size', 'openings', 'look', 'furniture'] as const;
type Step = (typeof STEPS)[number];

const STEP_TITLES: Readonly<Record<Step, string>> = {
  type: 'Room type',
  size: 'Shape and size',
  openings: 'Door and windows',
  look: 'Look',
  furniture: 'Furniture',
};

const LEVEL_TEXT: Readonly<Record<WizardLevel, { name: string; description: string }>> = {
  empty: { name: 'Empty', description: 'Just the walls, floor and finishes.' },
  essentials: { name: 'Essentials', description: 'The main pieces, such as a bed and bedside tables.' },
  full: { name: 'Fully furnished', description: 'Everything, with storage, a rug, lamps and plants.' },
};

const DOOR_TEXT: Readonly<Record<DoorPosition, string>> = {
  start: 'Near one corner',
  middle: 'In the middle',
  end: 'Near the other corner',
};

/**
 * The room wizard (PLAN 19.2, ADR-137): room type, shape and size, door and windows, a look and how much furniture,
 * one screen each, with a live 3D preview beside the steps (below them on phones). The furniture is placed by the
 * engine's own rules on the device; nothing is sent anywhere until the host saves the result.
 */
@Component({
  selector: 'sc-room-wizard',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    Alert,
    Button,
    DesignView3d,
    FormField,
    Input,
    LengthField,
    LucideArrowLeft,
    LucideArrowRight,
    LucideRotateCcw,
    LucideRotateCw,
    LucideShuffle,
  ],
  styles: `
    :host {
      display: grid;
      gap: var(--sc-space-5);
      grid-template-columns: minmax(0, 1fr);
    }
    @media (min-width: 60rem) {
      :host {
        grid-template-columns: minmax(20rem, 26rem) minmax(0, 1fr);
        align-items: start;
      }
      .preview {
        position: sticky;
        top: var(--sc-space-4);
      }
    }
    .steps {
      display: flex;
      flex-direction: column;
      gap: var(--sc-space-4);
      min-width: 0;
    }
    .progress {
      display: flex;
      flex-wrap: wrap;
      gap: var(--sc-space-1);
      margin: 0;
      padding: 0;
      list-style: none;
      font-size: var(--sc-text-sm);
    }
    .progress button {
      min-height: 2.25rem;
      padding: 0 var(--sc-space-2);
      border: 1px solid var(--sc-color-border);
      border-radius: 999px;
      background: var(--sc-color-surface);
      color: var(--sc-color-text-muted);
      font: inherit;
      cursor: pointer;
    }
    .progress button[aria-current='step'] {
      border-color: var(--sc-color-accent-strong);
      color: var(--sc-color-text);
      font-weight: 600;
    }
    .progress button:disabled {
      cursor: default;
      opacity: 0.6;
    }
    .progress button:focus-visible {
      outline: 2px solid var(--sc-color-accent-strong);
      outline-offset: 2px;
    }
    h2 {
      margin: 0;
    }
    h2:focus {
      outline: none;
    }
    fieldset {
      display: flex;
      flex-direction: column;
      gap: var(--sc-space-2);
      margin: 0;
      padding: 0;
      border: none;
      min-width: 0;
    }
    legend {
      margin-bottom: var(--sc-space-2);
      font-weight: 600;
    }
    .choices {
      display: grid;
      gap: var(--sc-space-2);
      grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr));
    }
    .choice {
      position: relative;
      display: flex;
      flex-direction: column;
      gap: var(--sc-space-1);
      padding: var(--sc-space-2);
      border: 1px solid var(--sc-color-border);
      border-radius: var(--sc-radius-md);
      background: var(--sc-color-surface);
      cursor: pointer;
    }
    .choice:has(input:checked) {
      border-color: var(--sc-color-accent-strong);
      box-shadow: inset 0 0 0 1px var(--sc-color-accent-strong);
    }
    .choice:has(input:focus-visible) {
      outline: 2px solid var(--sc-color-accent-strong);
      outline-offset: 2px;
    }
    .choice input {
      position: absolute;
      opacity: 0;
      pointer-events: none;
    }
    .choice img {
      width: 100%;
      aspect-ratio: 4 / 3;
      object-fit: cover;
      border-radius: var(--sc-radius-sm);
    }
    .choice svg.shape {
      width: 100%;
      height: 4rem;
    }
    .choice svg.shape polygon {
      fill: var(--sc-color-surface-sunken);
      stroke: var(--sc-color-text);
      stroke-width: 80;
    }
    .choice small,
    .row small {
      color: var(--sc-color-text-muted);
    }
    .swatch {
      display: flex;
      height: 3rem;
      overflow: hidden;
      border: 1px solid var(--sc-color-border);
      border-radius: var(--sc-radius-sm);
    }
    .swatch span {
      flex: 1;
    }
    .row {
      display: flex;
      gap: var(--sc-space-2);
      align-items: flex-start;
      padding: var(--sc-space-2);
      border: 1px solid var(--sc-color-border);
      border-radius: var(--sc-radius-md);
      cursor: pointer;
    }
    .row:has(input:checked) {
      border-color: var(--sc-color-accent-strong);
    }
    .row span {
      display: flex;
      flex-direction: column;
    }
    .sizes {
      display: grid;
      gap: var(--sc-space-3);
      grid-template-columns: repeat(auto-fill, minmax(8rem, 1fr));
    }
    .windows {
      display: grid;
      gap: var(--sc-space-1);
      grid-template-columns: repeat(auto-fill, minmax(8rem, 1fr));
    }
    .windows label {
      display: flex;
      gap: var(--sc-space-2);
      align-items: center;
      min-height: 2.75rem;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: var(--sc-space-2);
      justify-content: space-between;
    }
    .preview {
      display: flex;
      flex-direction: column;
      gap: var(--sc-space-2);
      min-width: 0;
    }
    .preview sc-design-view-3d {
      height: clamp(16rem, 55vh, 36rem);
      border-radius: var(--sc-radius-lg);
    }
    .view {
      position: relative;
    }
    .turn {
      position: absolute;
      inset-block-end: var(--sc-space-3);
      inset-inline-start: 50%;
      display: flex;
      align-items: center;
      gap: var(--sc-space-1);
      padding: 0.1875rem;
      border-radius: var(--sc-radius-pill);
      background: var(--sc-color-surface);
      box-shadow: var(--sc-shadow-md);
      color: var(--sc-color-text-muted);
      font-size: var(--sc-text-sm, 0.875rem);
      white-space: nowrap;
      transform: translateX(-50%);
    }
    .turn button {
      display: grid;
      place-items: center;
      width: 2.75rem;
      height: 2.75rem;
      padding: 0;
      border: none;
      border-radius: 50%;
      background: none;
      color: var(--sc-color-text);
      cursor: pointer;
    }
    .turn svg {
      width: 1.25rem;
      height: 1.25rem;
    }
    .turn button:focus-visible {
      outline: none;
      box-shadow: var(--sc-focus-ring);
    }
    @media (hover: hover) {
      .turn button:hover {
        background: var(--sc-color-surface-sunken);
      }
    }
    .preview p {
      margin: 0;
    }
  `,
  template: `
    <section class="steps" aria-labelledby="sc-wizard-step-title">
      <ol class="progress" aria-label="Steps">
        @for (s of steps; track s; let i = $index) {
          <li>
            <button
              type="button"
              [attr.aria-current]="s === step() ? 'step' : null"
              [disabled]="i > furthest()"
              (click)="goTo(i)"
            >
              {{ i + 1 }}. {{ titles[s] }}
            </button>
          </li>
        }
      </ol>

      <h2 id="sc-wizard-step-title" #stepTitle tabindex="-1">{{ titles[step()] }}</h2>

      @switch (step()) {
        @case ('type') {
          <fieldset>
            <legend class="sc-visually-hidden">What kind of room is it?</legend>
            <div class="choices">
              @for (t of roomTypes; track t.id) {
                <label class="choice">
                  <input
                    type="radio"
                    name="sc-wizard-type"
                    [value]="t.id"
                    [checked]="roomType() === t.id"
                    (change)="setRoomType(t.id)"
                  />
                  @if (t.photo) {
                    <img [src]="t.photo" alt="" loading="lazy" />
                  }
                  {{ t.name }}
                </label>
              }
            </div>
          </fieldset>
        }
        @case ('size') {
          <fieldset>
            <legend>Shape</legend>
            <div class="choices">
              @for (s of shapes; track s.shape) {
                <label class="choice">
                  <input
                    type="radio"
                    name="sc-wizard-shape"
                    [value]="s.shape"
                    [checked]="shape() === s.shape"
                    (change)="setShape(s.shape)"
                  />
                  <svg class="shape" viewBox="-200 -3200 4400 3400" aria-hidden="true">
                    <polygon [attr.points]="s.points" />
                  </svg>
                  {{ s.label }}
                </label>
              }
            </div>
          </fieldset>
          <div class="sizes">
            <sc-length-field
              label="Width"
              [valueMm]="widthMm()"
              [units]="units()"
              [minMm]="limits.minMm"
              [maxMm]="limits.maxMm"
              (committed)="widthMm.set($event)"
            />
            <sc-length-field
              label="Length"
              [valueMm]="lengthMm()"
              [units]="units()"
              [minMm]="limits.minMm"
              [maxMm]="limits.maxMm"
              (committed)="lengthMm.set($event)"
            />
            <sc-length-field
              label="Ceiling height"
              [valueMm]="ceilingMm()"
              [units]="units()"
              [minMm]="limits.minCeilingMm"
              [maxMm]="limits.maxCeilingMm"
              (committed)="ceilingMm.set($event)"
            />
          </div>
          <p data-testid="wizard-area">Floor area: {{ area() }} m²</p>
        }
        @case ('openings') {
          <fieldset>
            <legend>Door</legend>
            <sc-form-field label="Wall with the door">
              <select scInput [value]="doorWallId() ?? ''" (change)="setDoorWall($event)">
                <option value="">No door</option>
                @for (w of walls(); track w.id) {
                  <option [value]="w.id" [selected]="w.id === doorWallId()">{{ w.label }}</option>
                }
              </select>
            </sc-form-field>
            @if (doorWallId()) {
              <div class="choices" role="radiogroup" aria-label="Where along the wall">
                @for (p of doorPositions; track p) {
                  <label class="choice">
                    <input
                      type="radio"
                      name="sc-wizard-door"
                      [value]="p"
                      [checked]="doorAt() === p"
                      (change)="doorAt.set(p)"
                    />
                    {{ doorText[p] }}
                  </label>
                }
              </div>
            }
          </fieldset>
          <fieldset>
            <legend>Windows</legend>
            <p class="sc-muted">One window on each wall you tick, up to {{ limits.maxWindows }}.</p>
            <div class="windows">
              @for (w of walls(); track w.id) {
                <label>
                  <input
                    type="checkbox"
                    [checked]="windowWallIds().includes(w.id)"
                    [disabled]="
                      !windowWallIds().includes(w.id) && windowWallIds().length >= limits.maxWindows
                    "
                    (change)="toggleWindow(w.id)"
                  />
                  {{ w.label }}
                </label>
              }
            </div>
          </fieldset>
          <p class="sc-muted">The walls are numbered round the room, starting with the one at the front.</p>
        }
        @case ('look') {
          <fieldset>
            <legend class="sc-visually-hidden">Choose a look</legend>
            <div class="choices">
              @for (l of looks; track l.id) {
                <label class="choice">
                  <input
                    type="radio"
                    name="sc-wizard-look"
                    [value]="l.id"
                    [checked]="lookId() === l.id"
                    (change)="lookId.set(l.id)"
                  />
                  <span class="swatch" aria-hidden="true">
                    <span [style.background]="l.wallColour"></span>
                    <span [style.background]="l.ceilingColour"></span>
                  </span>
                  {{ l.name }}
                  <small>{{ l.description }}</small>
                </label>
              }
            </div>
          </fieldset>
        }
        @case ('furniture') {
          <fieldset>
            <legend class="sc-visually-hidden">How much furniture?</legend>
            @for (l of levels; track l) {
              <label class="row">
                <input
                  type="radio"
                  name="sc-wizard-level"
                  [value]="l"
                  [checked]="level() === l"
                  (change)="level.set(l)"
                />
                <span>
                  {{ levelText[l].name }}
                  <small>{{ levelText[l].description }}</small>
                </span>
              </label>
            }
          </fieldset>
          @if (level() !== 'empty') {
            <div>
              <button scButton="secondary" type="button" (click)="anotherLayout()">
                <svg lucideShuffle aria-hidden="true"></svg> Try another layout
              </button>
            </div>
          }
          @if (purpose() !== 'replace') {
            <sc-form-field [label]="nameLabel()" [error]="nameError()">
              <input
                scInput
                type="text"
                maxlength="100"
                autocomplete="off"
                [value]="name()"
                (input)="setName($event)"
              />
            </sc-form-field>
          }
        }
      }

      @if (step() !== 'type' && problems().length > 0) {
        <sc-alert tone="info">
          @for (p of problems(); track p) {
            <span>{{ p }} </span>
          }
        </sc-alert>
      }
      @if (error()) {
        <sc-alert tone="danger">{{ error() }}</sc-alert>
      }

      <div class="actions">
        @if (index() > 0) {
          <button scButton="ghost" type="button" (click)="back()">
            <svg lucideArrowLeft aria-hidden="true"></svg> Back
          </button>
        } @else {
          <span></span>
        }
        @if (step() !== 'furniture') {
          <button scButton type="button" [disabled]="!canGoOn()" (click)="next()">
            Next <svg lucideArrowRight aria-hidden="true"></svg>
          </button>
        } @else {
          <button scButton type="button" [disabled]="busy() || !canGoOn()" (click)="finish()">
            {{ busy() ? 'Saving…' : finishLabel() }}
          </button>
        }
      </div>
    </section>

    <div class="preview">
      @if (catalogueMap(); as items) {
        <div class="view">
          <sc-design-view-3d
            #view
            [geometry]="result().geometry"
            [scene]="design().scene"
            [catalogue]="items"
            [resolveUrl]="resolveMedia"
            [lookOnly]="true"
            mode="orbit"
          />
          <div class="turn" role="group" aria-label="Turn the room">
            <button type="button" aria-label="Turn left" title="Turn left" (click)="view.turnBy(-45)">
              <svg lucideRotateCcw aria-hidden="true"></svg>
            </button>
            <span>Drag to turn</span>
            <button type="button" aria-label="Turn right" title="Turn right" (click)="view.turnBy(45)">
              <svg lucideRotateCw aria-hidden="true"></svg>
            </button>
          </div>
        </div>
      } @else {
        <p class="sc-muted" role="status">Loading the furniture…</p>
      }
      <p class="sc-muted" role="status" data-testid="wizard-summary">{{ summary() }}</p>
    </div>
  `,
})
export class RoomWizard implements OnInit {
  private readonly api = inject(ProjectsApi);
  private readonly stepTitle = viewChild.required<ElementRef<HTMLElement>>('stepTitle');

  readonly purpose = input<WizardPurpose>('project');
  readonly units = input<LengthUnits>('metric');
  readonly busy = input(false);
  readonly error = input<string | null>(null);
  /** Starting ceiling height, such as the open room's when replacing it. */
  readonly initialCeilingMm = input<number | null>(null);
  readonly finished = output<WizardResult>();

  protected readonly steps = STEPS;
  protected readonly titles = STEP_TITLES;
  protected readonly shapes = SHAPE_TILES;
  protected readonly looks = WIZARD_LOOKS;
  protected readonly levels = WIZARD_LEVELS;
  protected readonly levelText = LEVEL_TEXT;
  protected readonly doorPositions = DOOR_POSITIONS;
  protected readonly doorText = DOOR_TEXT;
  protected readonly limits = WIZARD_SIZE_LIMITS;
  protected readonly roomTypes = WIZARD_ROOM_TYPES.map((id) => {
    const photo = FURNISH_ROOMS.find((r) => r.id === id)?.photo;
    return { id, name: WIZARD_ROOM_NAMES[id], photo: photo ? PLANNER_ASSET_BASE + photo : null };
  });
  protected readonly resolveMedia = (path: string): string | null => this.api.mediaUrl(path);

  protected readonly index = signal(0);
  /** The furthest step reached, so the step list can jump back and forth between the ones already seen. */
  protected readonly furthest = signal(0);
  protected readonly step = computed<Step>(() => STEPS[this.index()]);

  readonly roomType = signal<WizardRoomType>('bedroom');
  readonly shape = signal<RoomShape>('rectangle');
  readonly widthMm = signal(3600);
  readonly lengthMm = signal(4000);
  readonly ceilingMm = signal<number>(WIZARD_SIZE_LIMITS.defaultCeilingMm);
  readonly doorWallId = signal<string | null>('w1');
  readonly doorAt = signal<DoorPosition>('start');
  readonly windowWallIds = signal<readonly string[]>([]);
  readonly lookId = signal(WIZARD_LOOKS[0].id);
  readonly level = signal<WizardLevel>('essentials');
  readonly seed = signal(1);
  /** Null until the person types one: the room type's name is used until then. */
  private readonly typedName = signal<string | null>(null);
  private readonly items = signal<readonly CatalogueItemResponse[] | null>(null);
  private readonly loadFailed = signal(false);

  protected readonly name = computed(() => this.typedName() ?? WIZARD_ROOM_NAMES[this.roomType()]);
  protected readonly nameError = computed(() => (this.name().trim() === '' ? 'Give it a name.' : null));
  protected readonly nameLabel = computed(() =>
    this.purpose() === 'project' ? 'Project name' : 'Room name',
  );
  protected readonly finishLabel = computed(() =>
    this.purpose() === 'project'
      ? 'Create project'
      : this.purpose() === 'room'
        ? 'Add room'
        : 'Use this room',
  );

  /** The live catalogue once loaded; the seeded sizes before then, and if it can't be loaded. */
  private readonly catalogue = computed(() => {
    const items = this.items();
    return items
      ? wizardCatalogue(items.map((i) => ({ ...i, variants: i.variants.map((v) => v.name) })))
      : seedCatalogue();
  });
  protected readonly catalogueMap = computed(() => {
    const items = this.items();
    if (!items) return this.loadFailed() ? new Map<string, CatalogueItemResponse>() : null;
    return new Map(items.map((i) => [i.id, i] as const));
  });

  protected readonly walls = computed(() =>
    wizardOutline(this.shape(), this.widthMm(), this.lengthMm(), this.ceilingMm()).walls.map((w, i) => ({
      id: w.id,
      label: `Wall ${i + 1}`,
    })),
  );

  readonly result = computed(() =>
    wizardRoom({
      shape: this.shape(),
      widthMm: this.widthMm(),
      lengthMm: this.lengthMm(),
      ceilingHeightMm: this.ceilingMm(),
      door: this.doorWallId() ? { wallId: this.doorWallId() as string, at: this.doorAt() } : null,
      windowWallIds: this.windowWallIds(),
    }),
  );

  readonly design = computed(() =>
    wizardDesign({
      roomType: this.roomType(),
      geometry: this.result().geometry,
      lookId: this.lookId(),
      level: this.level(),
      seed: this.seed(),
      catalogue: this.catalogue(),
    }),
  );

  protected readonly area = computed(() => floorAreaM2(this.result().geometry).toFixed(1));
  protected readonly problems = computed(() => this.result().problems);

  protected readonly summary = computed(() => {
    const placed = this.design().scene.items.length;
    const leftOut = this.design().leftOut;
    const pieces =
      this.level() === 'empty'
        ? 'No furniture.'
        : `${placed} ${placed === 1 ? 'piece' : 'pieces'} of furniture.`;
    const missing = leftOut.length > 0 ? ` Left out, as there is no room: ${leftOut.join(', ')}.` : '';
    return `${WIZARD_ROOM_NAMES[this.roomType()]}, ${this.area()} m². ${pieces}${missing}`;
  });

  protected readonly canGoOn = computed(() => {
    if (this.step() === 'size' || this.step() === 'openings' || this.step() === 'furniture') {
      // Problems from the size itself stop the wizard; a door or window that didn't fit is only a warning.
      const sizeOk = !this.problems().some((p) => /must be between/.test(p));
      return (
        sizeOk && (this.step() !== 'furniture' || this.purpose() === 'replace' || this.nameError() === null)
      );
    }
    return true;
  });

  ngOnInit(): void {
    const ceiling = this.initialCeilingMm();
    if (ceiling !== null) this.ceilingMm.set(ceiling);
    this.resetOpenings();
    void this.loadCatalogue();
  }

  protected setRoomType(type: WizardRoomType): void {
    this.roomType.set(type);
  }

  protected setShape(shape: RoomShape): void {
    this.shape.set(shape);
    this.resetOpenings();
  }

  protected setDoorWall(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    this.doorWallId.set(value || null);
  }

  protected toggleWindow(wallId: string): void {
    this.windowWallIds.update((ids) =>
      ids.includes(wallId) ? ids.filter((id) => id !== wallId) : [...ids, wallId],
    );
  }

  protected setName(event: Event): void {
    this.typedName.set((event.target as HTMLInputElement).value);
  }

  protected anotherLayout(): void {
    this.seed.update((s) => s + 1);
  }

  protected goTo(index: number): void {
    if (index > this.furthest()) return;
    this.index.set(index);
    this.focusTitle();
  }

  protected next(): void {
    if (!this.canGoOn()) return;
    this.index.update((i) => Math.min(i + 1, STEPS.length - 1));
    this.furthest.update((f) => Math.max(f, this.index()));
    this.focusTitle();
  }

  protected back(): void {
    this.index.update((i) => Math.max(i - 1, 0));
    this.focusTitle();
  }

  protected finish(): void {
    if (!this.canGoOn() || this.busy()) return;
    this.finished.emit({
      name: this.name().trim(),
      roomType: this.roomType(),
      geometry: this.result().geometry,
      scene: this.design().scene,
    });
  }

  /** The door near a corner of wall 1 and a window opposite, for the shape as it is now. */
  private resetOpenings(): void {
    const outline = wizardOutline(this.shape(), this.widthMm(), this.lengthMm(), this.ceilingMm());
    const openings = defaultWizardOpenings(outline);
    this.doorWallId.set(openings.door?.wallId ?? null);
    this.doorAt.set(openings.door?.at ?? 'start');
    this.windowWallIds.set(openings.windowWallIds);
  }

  private async loadCatalogue(): Promise<void> {
    try {
      this.items.set(await this.api.listWholeCatalogue());
    } catch {
      // The wizard still works with the seeded sizes; the preview shows boxes in place of models.
      this.loadFailed.set(true);
    }
  }

  private focusTitle(): void {
    // After the new step renders, so screen readers hear its title.
    queueMicrotask(() => this.stepTitle().nativeElement.focus());
  }
}
