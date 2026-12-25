import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { LucideArrowLeft, LucideChevronDown, LucidePlus, LucideWandSparkles } from '@lucide/angular';
import {
  type LengthUnits,
  ROOF_TYPES,
  ROOM_SHAPES,
  type RoofType,
  type RoomShape,
  STAIR_TYPES,
  type StairType,
} from '@spacecraft/planner/engine';
import {
  LengthField,
  OPENING_CHOICES,
  type OpeningChoice,
  OpeningPicture,
} from '@spacecraft/planner/floorplan';
import type { CatalogueItemResponse } from '@spacecraft/shared/models';
import { Button, FormField, Input } from '@spacecraft/shared/ui';
import { BuildIcon } from './build-icon';
import { CONSTRUCTION_TITLES, type ConstructionGroup, constructionGroups } from './build-panel';
import { CatalogueGrid } from './catalogue-grid';
import { ROOF_NAMES, STAIR_NAMES } from './house-inspector';

export const SHAPE_NAMES: Record<RoomShape, string> = {
  rectangle: 'Rectangle',
  l: 'L-shaped',
  t: 'T-shaped',
  u: 'U-shaped',
  'cut-corner': 'Cut corner',
  angled: 'Angled',
};

/** A room to add: its name (null: numbered by the editor), shape and size. */
export interface NewRoomChoice {
  readonly name: string | null;
  readonly shape: RoomShape;
  readonly widthMm: number;
  readonly lengthMm: number;
}

type GroupId = 'room' | 'walls' | 'openings' | 'stairs' | 'roof' | 'construction';
type Page = 'size' | ConstructionGroup;

/** What a room pressed from its shape tile starts as; the side bar changes it. */
const QUICK_ROOM = { widthMm: 4000, lengthMm: 3000 };

/**
 * Build in the house editor (PLAN sections 20.1 and 23, ADR-157): folding groups of picture tiles, as in the room
 * planner. A shape adds a room of that shape at once, to be named and sized in the side bar; "Exact size" asks first.
 * Doors and windows go on the selected wall, or on the selected room's freest one. Stairs, roofs and construction
 * pieces follow.
 */
@Component({
  selector: 'sc-house-build-panel',
  imports: [
    BuildIcon,
    Button,
    CatalogueGrid,
    FormField,
    Input,
    LengthField,
    LucideArrowLeft,
    LucideChevronDown,
    LucidePlus,
    LucideWandSparkles,
    OpeningPicture,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './panel-tiles.scss',
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: var(--sc-space-3);
    }
    section,
    .size-form {
      display: flex;
      flex-direction: column;
      gap: var(--sc-space-2);
    }
    .size-form {
      gap: var(--sc-space-3);
    }
    section > h3 {
      margin: 0;
    }
  `,
  template: `
    @if (page(); as p) {
      <div class="head">
        <button class="back" type="button" (click)="closePage()">
          <svg lucideArrowLeft aria-hidden="true"></svg> Build
        </button>
        <h3 id="sc-house-build-page" tabindex="-1">{{ p === 'size' ? 'Room by size' : titles[p] }}</h3>
      </div>
      @if (p === 'size') {
        <!-- Not a form: Enter in a length confirms that length, and must not add the room before the rest is typed. -->
        <div class="size-form">
          <sc-form-field label="Name">
            <input
              scInput
              type="text"
              maxlength="100"
              placeholder="New room"
              [value]="name()"
              (input)="name.set(text($event))"
              data-testid="new-room-name"
            />
          </sc-form-field>
          <sc-form-field label="Shape">
            <select scInput [value]="shape()" (change)="shape.set($any(text($event)))">
              @for (s of shapes; track s) {
                <option [value]="s" [selected]="s === shape()">{{ shapeNames[s] }}</option>
              }
            </select>
          </sc-form-field>
          <sc-length-field
            label="Width (west to east)"
            [valueMm]="widthMm()"
            [units]="units()"
            [minMm]="1000"
            [maxMm]="30000"
            (committed)="widthMm.set($event)"
          />
          <sc-length-field
            label="Length (south to north)"
            [valueMm]="lengthMm()"
            [units]="units()"
            [minMm]="1000"
            [maxMm]="30000"
            (committed)="lengthMm.set($event)"
          />
          <button scButton type="button" (click)="create()" data-testid="add-room">
            <svg lucidePlus aria-hidden="true"></svg> Add room
          </button>
        </div>
      } @else {
        <p class="sc-muted small">Drag one into a room, or press it. They move and resize like furniture.</p>
        <sc-catalogue-grid
          [items]="pageItems()"
          [units]="units()"
          [resolveUrl]="resolveUrl()"
          [favourites]="favourites()"
          [label]="titles[p]"
          (added)="added.emit($event)"
          (favourite)="favourite.emit($event)"
        />
      }
    } @else {
      <section>
        <h3>
          <button
            class="group"
            type="button"
            aria-controls="sc-house-build-room"
            [attr.aria-expanded]="isOpen('room')"
            (click)="toggle('room')"
          >
            Create room <svg lucideChevronDown aria-hidden="true"></svg>
          </button>
        </h3>
        @if (isOpen('room')) {
          <ul id="sc-house-build-room" class="tiles">
            @for (s of shapes; track s) {
              <li>
                <button class="tile" type="button" [attr.data-shape]="s" (click)="quickRoom(s)">
                  <span class="picture"><sc-build-icon [name]="$any('shape:' + s)" /></span>
                  <span class="label">{{ shapeNames[s] }}</span>
                </button>
              </li>
            }
            <li>
              <button class="tile" type="button" data-page="size" (click)="openPage('size')">
                <span class="picture"><sc-build-icon name="size" /></span>
                <span class="label">Exact size</span>
              </button>
            </li>
            <li>
              <button class="tile" type="button" data-tile="wizard" (click)="wizard.emit()">
                <span class="picture"><svg lucideWandSparkles aria-hidden="true"></svg></span>
                <span class="label">Room wizard</span>
              </button>
            </li>
          </ul>
        }
      </section>

      <section>
        <h3>
          <button
            class="group"
            type="button"
            aria-controls="sc-house-build-walls"
            [attr.aria-expanded]="isOpen('walls')"
            (click)="toggle('walls')"
          >
            Walls <svg lucideChevronDown aria-hidden="true"></svg>
          </button>
        </h3>
        @if (isOpen('walls')) {
          <ul id="sc-house-build-walls" class="tiles">
            <li>
              <button class="tile" type="button" data-tile="draw-walls" (click)="drawWalls.emit()">
                <span class="picture"><sc-build-icon name="draw-wall" /></span>
                <span class="label">Draw walls</span>
              </button>
            </li>
            <li>
              <button class="tile" type="button" data-tile="add-wall" (click)="addWall.emit()">
                <span class="picture"><sc-build-icon name="add-wall" /></span>
                <span class="label">Add a wall</span>
              </button>
            </li>
          </ul>
        }
      </section>

      <section>
        <h3>
          <button
            class="group"
            type="button"
            aria-controls="sc-house-build-openings"
            [attr.aria-expanded]="isOpen('openings')"
            (click)="toggle('openings')"
          >
            Doors and windows <svg lucideChevronDown aria-hidden="true"></svg>
          </button>
        </h3>
        @if (isOpen('openings')) {
          <div id="sc-house-build-openings">
            <p class="sc-muted small target" data-testid="opening-target">
              @if (openingTarget(); as t) {
                Goes {{ t }}.
              } @else {
                Select a wall or a room first.
              }
            </p>
            <ul class="tiles">
              @for (o of openings; track o.name) {
                <li>
                  <button
                    class="tile"
                    type="button"
                    [attr.data-opening-choice]="o.name"
                    (click)="opening.emit(o)"
                  >
                    <span class="picture"><sc-opening-picture [choice]="o" /></span>
                    <span class="label">{{ o.name }}</span>
                  </button>
                </li>
              }
            </ul>
          </div>
        }
      </section>

      <section>
        <h3>
          <button
            class="group"
            type="button"
            aria-controls="sc-house-build-stairs"
            [attr.aria-expanded]="isOpen('stairs')"
            (click)="toggle('stairs')"
          >
            Stairs <svg lucideChevronDown aria-hidden="true"></svg>
          </button>
        </h3>
        @if (isOpen('stairs')) {
          <div id="sc-house-build-stairs">
            @if (!hasFloorAbove()) {
              <p class="sc-muted small target">
                @if (stairsFrom(); as from) {
                  On the top floor, a stair comes up from {{ from }}. To climb higher:
                } @else {
                  A stair adds the floor above and a landing. For an empty floor:
                }
                <button class="link" type="button" data-testid="stairs-add-floor" (click)="floorAbove.emit()">
                  Add a floor above
                </button>
              </p>
            }
            <ul class="tiles">
              @for (t of stairTypes; track t) {
                <li>
                  <button class="tile" type="button" (click)="stair.emit(t)">
                    <span class="picture"><sc-build-icon [name]="$any('stair:' + t)" /></span>
                    <span class="label">{{ stairNames[t] }}</span>
                  </button>
                </li>
              }
            </ul>
          </div>
        }
      </section>

      <section>
        <h3>
          <button
            class="group"
            type="button"
            aria-controls="sc-house-build-roof"
            [attr.aria-expanded]="isOpen('roof')"
            (click)="toggle('roof')"
          >
            Roof <svg lucideChevronDown aria-hidden="true"></svg>
          </button>
        </h3>
        @if (isOpen('roof')) {
          <ul id="sc-house-build-roof" class="tiles">
            @for (t of roofTypes; track t) {
              <li>
                <button class="tile" type="button" (click)="roof.emit(t)">
                  <span class="picture"><sc-build-icon [name]="$any('roof:' + t)" /></span>
                  <span class="label">{{ roofNames[t] }}</span>
                </button>
              </li>
            }
          </ul>
        }
      </section>

      @if (construction().length > 0) {
        <section>
          <h3>
            <button
              class="group"
              type="button"
              aria-controls="sc-house-build-construction"
              [attr.aria-expanded]="isOpen('construction')"
              (click)="toggle('construction')"
            >
              Construction <svg lucideChevronDown aria-hidden="true"></svg>
            </button>
          </h3>
          @if (isOpen('construction')) {
            <ul id="sc-house-build-construction" class="tiles">
              @for (g of construction(); track g.id) {
                <li>
                  <button class="tile" type="button" [attr.data-page]="g.id" (click)="openPage(g.id)">
                    <span class="picture">
                      @if (g.picture; as src) {
                        <img [src]="src" alt="" loading="lazy" />
                      }
                    </span>
                    <span class="label">{{ titles[g.id] }}</span>
                  </button>
                </li>
              }
            </ul>
          }
        </section>
      }
    }
  `,
})
export class HouseBuildPanel {
  readonly units = input<LengthUnits>('metric');
  readonly hasFloorAbove = input(false);
  /** The floor a stair starts on when it isn't the edited one: the one below the top floor. */
  readonly stairsFrom = input<string | null>(null);
  readonly items = input<readonly CatalogueItemResponse[]>([]);
  readonly resolveUrl = input<(path: string) => string | null>((path) => path);
  readonly favourites = input<ReadonlySet<string>>(new Set());
  /** Where a door or window pressed here goes ("on wall 2 of Kitchen", "in Kitchen"); null when nothing says. */
  readonly openingTarget = input<string | null>(null);

  readonly room = output<NewRoomChoice>();
  readonly wizard = output<void>();
  readonly opening = output<OpeningChoice>();
  readonly floorAbove = output<void>();
  readonly stair = output<StairType>();
  readonly roof = output<RoofType>();
  /** Drawing walls inside a room, on the plan. */
  readonly drawWalls = output<void>();
  /** One wall in the middle of the room, to move and size afterwards: no pointer needed. */
  readonly addWall = output<void>();
  readonly added = output<string>();
  readonly favourite = output<string>();

  protected readonly shapes = ROOM_SHAPES;
  protected readonly shapeNames = SHAPE_NAMES;
  protected readonly openings = OPENING_CHOICES;
  protected readonly stairTypes = STAIR_TYPES;
  protected readonly stairNames = STAIR_NAMES;
  protected readonly roofTypes = ROOF_TYPES;
  protected readonly roofNames = ROOF_NAMES;
  protected readonly titles = CONSTRUCTION_TITLES;

  protected readonly name = signal('');
  protected readonly shape = signal<RoomShape>('rectangle');
  protected readonly widthMm = signal(QUICK_ROOM.widthMm);
  protected readonly lengthMm = signal(QUICK_ROOM.lengthMm);

  /** The page behind a tile; null shows the groups. */
  protected readonly page = signal<Page | null>(null);
  private readonly folded = signal<ReadonlySet<GroupId>>(new Set());
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly construction = computed(() =>
    constructionGroups(this.items()).map((g) => ({
      ...g,
      picture: g.items[0].thumbnailUrl ? this.resolveUrl()(g.items[0].thumbnailUrl) : null,
    })),
  );
  protected readonly pageItems = computed(
    () => this.construction().find((g) => g.id === this.page())?.items ?? [],
  );

  protected isOpen(id: GroupId): boolean {
    return !this.folded().has(id);
  }

  protected toggle(id: GroupId): void {
    const next = new Set(this.folded());
    if (!next.delete(id)) next.add(id);
    this.folded.set(next);
  }

  protected openPage(page: Page): void {
    this.page.set(page);
    // Focus follows into the page, and back to its tile, for keyboard and screen reader users.
    this.focusNext('#sc-house-build-page');
  }

  protected closePage(): void {
    const page = this.page();
    this.page.set(null);
    this.focusNext(`.tile[data-page="${page}"]`);
  }

  private focusNext(selector: string): void {
    afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus(), {
      injector: this.injector,
    });
  }

  protected quickRoom(shape: RoomShape): void {
    this.room.emit({ name: null, shape, ...QUICK_ROOM });
  }

  protected create(): void {
    this.room.emit({
      name: this.name().trim() || null,
      shape: this.shape(),
      widthMm: this.widthMm(),
      lengthMm: this.lengthMm(),
    });
    this.name.set('');
  }

  protected text(event: Event): string {
    return (event.target as HTMLInputElement | HTMLSelectElement).value;
  }
}
