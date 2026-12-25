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
import { LucideArrowLeft } from '@lucide/angular';
import {
  FENCE_STYLES,
  type FenceStyle,
  GROUND_COVERS,
  type GroundCover,
  type GroundMode,
  type HousePlot,
  isAxisRectangle,
  type LengthUnits,
  PATH_MATERIALS,
  type PathMaterial,
  plotAreaM2,
  type PoolKind,
  type PoolShape,
  SURFACE_MATERIALS,
  type SurfaceMaterial,
} from '@spacecraft/planner/engine';
import { LengthField } from '@spacecraft/planner/floorplan';
import type { CatalogueItemResponse } from '@spacecraft/shared/models';
import { Button, FormField, Input } from '@spacecraft/shared/ui';
import { BuildIcon, type BuildIconName } from './build-icon';
import { CatalogueGrid } from './catalogue-grid';
import { PLANNER_ASSET_BASE } from './furnish-panel';
import { OUTDOOR_GROUPS } from './outdoor-groups.generated';
import { COVER_NAMES, FENCE_NAMES, MATERIAL_COLOURS, PATH_NAMES, SURFACE_NAMES } from './outdoor-names';

/** A tool the Outdoor panel starts in the plan; the editor runs it and calls the store (PLAN sections 21.2 to 21.4). */
export type OutdoorTool =
  | { readonly kind: 'surface'; readonly material: SurfaceMaterial; readonly shape: 'rectangle' | 'outline' }
  | { readonly kind: 'path'; readonly material: PathMaterial; readonly widthMm: number }
  | {
      readonly kind: 'fence';
      readonly style: FenceStyle;
      readonly heightMm: number;
      readonly roundPlot: boolean;
    }
  | { readonly kind: 'pool'; readonly poolKind: PoolKind; readonly shape: PoolShape }
  | { readonly kind: 'cover-area'; readonly cover: GroundCover }
  | { readonly kind: 'rocky-area' }
  | { readonly kind: 'trace-plot' }
  | { readonly kind: 'height-point'; readonly heightMm: number }
  | { readonly kind: 'hill'; readonly radiusMm: number; readonly heightMm: number }
  | { readonly kind: 'flatten'; readonly radiusMm: number; readonly heightMm: number };

/** Directions for Tilt, anticlockwise from east as the engine takes them. */
const DIRECTIONS: readonly { readonly name: string; readonly deg: number }[] = [
  { name: 'north', deg: 90 },
  { name: 'north-east', deg: 45 },
  { name: 'east', deg: 0 },
  { name: 'south-east', deg: 315 },
  { name: 'south', deg: 270 },
  { name: 'south-west', deg: 225 },
  { name: 'west', deg: 180 },
  { name: 'north-west', deg: 135 },
];
const STEEPNESS = [5, 10, 20, 50] as const;

const POOLS: readonly {
  readonly name: string;
  readonly icon: BuildIconName;
  readonly kind: PoolKind;
  readonly shape: PoolShape;
}[] = [
  { name: 'Rectangular pool', icon: 'pool:rectangle', kind: 'pool', shape: 'rectangle' },
  { name: 'Rounded pool', icon: 'pool:rounded', kind: 'pool', shape: 'rounded' },
  { name: 'Oval pool', icon: 'pool:oval', kind: 'pool', shape: 'oval' },
  { name: 'Draw a pool', icon: 'pool:outline', kind: 'pool', shape: 'outline' },
  { name: 'Pond', icon: 'pond', kind: 'pond', shape: 'oval' },
];

/** The photo texture each material has in 3D (ADR-151), so its tile shows the real thing. */
const TEXTURES: Record<SurfaceMaterial | PathMaterial, string> = {
  lawn: 'ground/grass',
  soil: 'ground/soil',
  sand: 'ground/sand',
  gravel: 'ground/gravel',
  'paving-sandstone': 'ground/paving-sandstone',
  'paving-slate': 'ground/paving-slate',
  'paving-brick': 'ground/paving-brick',
  'stepping-stones': 'ground/paving-slate',
  tiles: 'ground/pool-tiles',
  decking: 'floors/pine',
  concrete: 'floors/concrete',
};

interface HomeTile {
  /** The page it opens: a built group, or one of the catalogue's. */
  readonly id: string;
  readonly name: string;
  readonly icon?: BuildIconName;
  readonly picture?: string | null;
  /** A texture that fills the tile. */
  readonly texture?: string;
}

/**
 * Outdoor in the house editor (PLAN section 21.1): the plot and its ground, then the garden's surfaces, paths, fences
 * and pools, and the outdoor catalogue by group: picture tiles, each opening its page, as in Build (ADR-157). Tools
 * that need a place go out as `tool`; the editor draws them in the plan.
 */
@Component({
  selector: 'sc-house-outdoor-panel',
  imports: [BuildIcon, Button, CatalogueGrid, FormField, Input, LengthField, LucideArrowLeft],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './panel-tiles.scss',
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: var(--sc-space-3);
    }
    section {
      display: flex;
      flex-direction: column;
      gap: var(--sc-space-2);
    }
    .title {
      margin: 0;
      padding: var(--sc-space-2) var(--sc-space-1) 0;
      font-family: var(--sc-font-sans, sans-serif);
      font-size: var(--sc-text-sm, 0.875rem);
      font-weight: 600;
    }
    .body {
      display: flex;
      flex-direction: column;
      gap: var(--sc-space-3);
    }
    .choices {
      display: flex;
      flex-wrap: wrap;
      gap: var(--sc-space-2);
    }
    .segmented {
      display: flex;
      gap: var(--sc-space-1);
      margin: 0;
      padding: 0;
      border: none;
    }
    .segmented legend {
      margin-bottom: var(--sc-space-1);
      font-size: var(--sc-text-sm, 0.875rem);
      font-weight: 500;
    }
    .segmented label {
      display: inline-flex;
      align-items: center;
      gap: var(--sc-space-1);
      min-height: 2.25rem;
      padding: 0 var(--sc-space-3) 0 var(--sc-space-2);
      border-radius: var(--sc-radius-pill);
      background: var(--sc-color-surface-sunken);
      font-size: var(--sc-text-sm, 0.875rem);
      cursor: pointer;
    }
    .segmented label:has(input:checked) {
      background: var(--sc-color-accent-soft);
      box-shadow: inset 0 0 0 1px var(--sc-color-accent-strong);
    }
    .segmented label:has(input:focus-visible) {
      box-shadow: var(--sc-focus-ring);
    }
    .segmented input {
      accent-color: var(--sc-color-accent-strong);
    }
    .row {
      display: grid;
      grid-template-columns: 1fr 1fr;
      align-items: end;
      gap: var(--sc-space-2);
    }
  `,
  template: `
    @if (level() !== 0) {
      <p class="sc-muted small">The garden is edited on the ground floor: a tool here switches to it.</p>
    }

    @if (pageTitle(); as title) {
      <div class="head">
        <button class="back" type="button" (click)="closePage()">
          <svg lucideArrowLeft aria-hidden="true"></svg> Outdoor
        </button>
        <h3 id="sc-outdoor-page" tabindex="-1">{{ title }}</h3>
      </div>
    } @else {
      @for (h of home(); track h.title) {
        <section>
          <h3 class="title">{{ h.title }}</h3>
          <ul class="tiles">
            @for (t of h.tiles; track t.id) {
              <li>
                <button class="tile" type="button" [attr.data-page]="t.id" (click)="openPage(t.id)">
                  <span class="picture" [style.background-image]="t.texture ?? null">
                    @if (t.icon; as icon) {
                      <sc-build-icon [name]="icon" />
                    } @else if (t.picture) {
                      <img [src]="t.picture" alt="" loading="lazy" />
                    }
                  </span>
                  <span class="label">{{ t.name }}</span>
                </button>
              </li>
            }
          </ul>
        </section>
      }
    }

    <!-- Plot -->
    @if (page() === 'plot') {
      <div class="body" id="sc-outdoor-plot-body" role="group" aria-labelledby="sc-outdoor-page">
        @if (plot(); as p) {
          @if (rectangular()) {
            <div class="row">
              <sc-length-field
                label="Width (west to east)"
                [valueMm]="plotDims().width"
                [units]="units()"
                [minMm]="1000"
                [maxMm]="500000"
                (committed)="plotSize.emit({ widthMm: $event, depthMm: plotDims().depth })"
              />
              <sc-length-field
                label="Depth (south to north)"
                [valueMm]="plotDims().depth"
                [units]="units()"
                [minMm]="1000"
                [maxMm]="500000"
                (committed)="plotSize.emit({ widthMm: plotDims().width, depthMm: $event })"
              />
            </div>
          } @else {
            <p class="sc-muted small">A shaped plot: drag its corners and sides in the plan.</p>
          }
          <p class="small" data-testid="plot-area">
            {{ area() }}, {{ p.outline.length }} corners. Rooms and anything past it are outlined in red.
          </p>
          <div class="choices">
            <button scButton="secondary" size="sm" type="button" (click)="editPlot.emit()">
              Edit corners and sides
            </button>
            @if (canTrace()) {
              <button
                scButton="secondary"
                size="sm"
                type="button"
                data-testid="trace-plot"
                (click)="tool.emit({ kind: 'trace-plot' })"
              >
                Trace on the floor plan
              </button>
            }
          </div>
          <fieldset class="segmented">
            <legend>Ground</legend>
            <label>
              <input
                type="radio"
                name="sc-ground-mode"
                value="flat"
                [checked]="p.ground.mode === 'flat'"
                (change)="groundMode.emit('flat')"
              />
              Flat
            </label>
            <label>
              <input
                type="radio"
                name="sc-ground-mode"
                value="sloped"
                [checked]="p.ground.mode === 'sloped'"
                (change)="groundMode.emit('sloped')"
                data-testid="ground-sloped"
              />
              Sloped
            </label>
          </fieldset>
          <p class="sc-muted small">
            Sloped is for hills, mountains or rocky ground. Back to flat keeps the heights for later.
          </p>
          <sc-form-field label="Natural ground">
            <select scInput [value]="p.ground.cover" (change)="groundCover.emit($any(text($event)))">
              @for (c of covers; track c) {
                <option [value]="c" [selected]="c === p.ground.cover">{{ coverNames[c] }}</option>
              }
            </select>
          </sc-form-field>
          <div class="row">
            <sc-form-field label="Another ground">
              <select scInput [value]="areaCover()" (change)="areaCover.set($any(text($event)))">
                @for (c of covers; track c) {
                  <option [value]="c" [selected]="c === areaCover()">{{ coverNames[c] }}</option>
                }
              </select>
            </sc-form-field>
            <button
              scButton="secondary"
              size="sm"
              type="button"
              class="align-end"
              (click)="tool.emit({ kind: 'cover-area', cover: areaCover() })"
            >
              Draw an area
            </button>
          </div>
          @if (p.ground.areas.length) {
            <p class="sc-muted small">
              {{ p.ground.areas.length }} {{ p.ground.areas.length === 1 ? 'area' : 'areas' }} of other
              ground: select the plot to remove one.
            </p>
          }
        } @else {
          <p class="sc-muted small">The plot appears when the house has been opened once.</p>
        }
      </div>
    }

    <!-- Ground (sloped only) -->
    @if (page() === 'ground' && plot()?.ground?.mode === 'sloped') {
      <div class="body" id="sc-outdoor-ground-body" role="group" aria-labelledby="sc-outdoor-page">
        <p class="sc-muted small">
          Heights are from the ground floor's level. Each tool adds or moves height points, which you can drag
          or type afterwards.
        </p>
        <div class="row">
          <sc-length-field
            label="Height"
            [valueMm]="pointHeight()"
            [units]="units()"
            [minMm]="-50000"
            [maxMm]="50000"
            (committed)="pointHeight.set($event)"
          />
          <button
            scButton="secondary"
            size="sm"
            type="button"
            (click)="tool.emit({ kind: 'height-point', heightMm: pointHeight() })"
            data-testid="add-height-point"
          >
            Add height points
          </button>
        </div>
        <div class="row">
          <sc-form-field label="Falls towards the">
            <select scInput [value]="direction()" (change)="direction.set(+text($event))">
              @for (d of directions; track d.deg) {
                <option [value]="d.deg" [selected]="d.deg === direction()">{{ d.name }}</option>
              }
            </select>
          </sc-form-field>
          <sc-form-field label="Steepness">
            <select scInput [value]="steepness()" (change)="steepness.set(+text($event))">
              @for (n of steepnesses; track n) {
                <option [value]="n" [selected]="n === steepness()">1 in {{ n }}</option>
              }
            </select>
          </sc-form-field>
        </div>
        <div class="choices">
          <button
            scButton="secondary"
            size="sm"
            type="button"
            (click)="tilt.emit({ towardsDeg: direction(), gradient: 1 / steepness() })"
          >
            Tilt the plot
          </button>
        </div>
        <div class="row">
          <sc-length-field
            label="Radius"
            [valueMm]="radius()"
            [units]="units()"
            [minMm]="1000"
            [maxMm]="100000"
            (committed)="radius.set($event)"
          />
          <sc-length-field
            label="Rise or depth"
            [valueMm]="hillHeight()"
            [units]="units()"
            [minMm]="100"
            [maxMm]="50000"
            (committed)="hillHeight.set($event)"
          />
        </div>
        <div class="choices">
          <button
            scButton="secondary"
            size="sm"
            type="button"
            (click)="tool.emit({ kind: 'hill', radiusMm: radius(), heightMm: hillHeight() })"
          >
            Hill
          </button>
          <button
            scButton="secondary"
            size="sm"
            type="button"
            (click)="tool.emit({ kind: 'hill', radiusMm: radius(), heightMm: -hillHeight() })"
          >
            Hollow
          </button>
          <button
            scButton="secondary"
            size="sm"
            type="button"
            (click)="tool.emit({ kind: 'flatten', radiusMm: radius(), heightMm: 0 })"
          >
            Flatten an area
          </button>
          <button scButton="secondary" size="sm" type="button" (click)="smooth.emit()">Smooth</button>
        </div>
      </div>
    }

    <!-- Surfaces -->
    @if (page() === 'surfaces') {
      <div class="body" id="sc-outdoor-surfaces-body" role="group" aria-labelledby="sc-outdoor-page">
        <fieldset class="segmented">
          <legend>Shape</legend>
          <label>
            <input
              type="radio"
              name="sc-surface-shape"
              [checked]="surfaceShape() === 'rectangle'"
              (change)="surfaceShape.set('rectangle')"
            />
            Rectangle
          </label>
          <label>
            <input
              type="radio"
              name="sc-surface-shape"
              [checked]="surfaceShape() === 'outline'"
              (change)="surfaceShape.set('outline')"
            />
            Draw outline
          </label>
        </fieldset>
        <ul class="tiles" aria-label="Surfaces to add">
          @for (m of surfaceMaterials; track m) {
            <li>
              <button
                class="tile"
                type="button"
                [attr.data-surface]="m"
                (click)="tool.emit({ kind: 'surface', material: m, shape: surfaceShape() })"
              >
                <span
                  class="picture"
                  [style.background-color]="colours[m]"
                  [style.background-image]="texture(m)"
                  aria-hidden="true"
                ></span>
                <span class="label">{{ surfaceNames[m] }}</span>
              </button>
            </li>
          }
        </ul>
      </div>
    }

    <!-- Paths -->
    @if (page() === 'paths') {
      <div class="body" id="sc-outdoor-paths-body" role="group" aria-labelledby="sc-outdoor-page">
        <sc-length-field
          label="Width"
          [valueMm]="pathWidth()"
          [units]="units()"
          [minMm]="300"
          [maxMm]="6000"
          (committed)="pathWidth.set($event)"
        />
        <ul class="tiles" aria-label="Paths to draw">
          @for (m of pathMaterials; track m) {
            <li>
              <button
                class="tile"
                type="button"
                [attr.data-path]="m"
                (click)="tool.emit({ kind: 'path', material: m, widthMm: pathWidth() })"
              >
                <span
                  class="picture"
                  [style.background-color]="colours[m]"
                  [style.background-image]="texture(m)"
                  aria-hidden="true"
                ></span>
                <span class="label">{{ pathNames[m] }}</span>
              </button>
            </li>
          }
        </ul>
      </div>
    }

    <!-- Fences -->
    @if (page() === 'fences') {
      <div class="body" id="sc-outdoor-fences-body" role="group" aria-labelledby="sc-outdoor-page">
        <ul class="tiles" aria-label="Styles">
          @for (f of fenceStyles; track f) {
            <li>
              <button
                class="tile"
                type="button"
                [attr.data-fence]="f"
                [attr.aria-pressed]="f === fenceStyle()"
                (click)="fenceStyle.set(f)"
              >
                <span class="picture"><sc-build-icon [name]="$any('fence:' + f)" /></span>
                <span class="label">{{ fenceNames[f] }}</span>
              </button>
            </li>
          }
        </ul>
        <sc-length-field
          label="Height"
          [valueMm]="fenceHeight()"
          [units]="units()"
          [minMm]="300"
          [maxMm]="3000"
          (committed)="fenceHeight.set($event)"
        />
        <div class="choices">
          <button
            scButton="secondary"
            size="sm"
            type="button"
            data-testid="draw-fence"
            (click)="
              tool.emit({ kind: 'fence', style: fenceStyle(), heightMm: fenceHeight(), roundPlot: false })
            "
          >
            Draw a line
          </button>
          <button
            scButton="secondary"
            size="sm"
            type="button"
            (click)="
              tool.emit({ kind: 'fence', style: fenceStyle(), heightMm: fenceHeight(), roundPlot: true })
            "
          >
            Round the plot
          </button>
        </div>
        <p class="sc-muted small">Select a fence to add a gate to it.</p>
      </div>
    }

    <!-- Pools and water -->
    @if (page() === 'pools') {
      <div class="body" id="sc-outdoor-pools-body" role="group" aria-labelledby="sc-outdoor-page">
        <ul class="tiles" aria-label="Pools and ponds to add">
          @for (p of pools; track p.name) {
            <li>
              <button
                class="tile"
                type="button"
                [attr.data-testid]="p.icon === 'pool:rectangle' ? 'add-pool' : null"
                (click)="tool.emit({ kind: 'pool', poolKind: p.kind, shape: p.shape })"
              >
                <span class="picture"><sc-build-icon [name]="p.icon" /></span>
                <span class="label">{{ p.name }}</span>
              </button>
            </li>
          }
        </ul>
        @if (groupItems().get('water'); as water) {
          <sc-catalogue-grid
            [items]="water"
            [units]="units()"
            [resolveUrl]="resolveUrl()"
            [favourites]="favourites()"
            label="Pool and water items"
            (added)="added.emit($event)"
            (favourite)="favourite.emit($event)"
          />
        }
      </div>
    }

    <!-- Outdoor catalogue groups -->
    @for (g of itemGroups(); track g.id) {
      @if (page() === g.id) {
        <div
          class="body"
          [id]="'sc-outdoor-' + g.id + '-body'"
          role="group"
          aria-labelledby="sc-outdoor-page"
        >
          @if (g.id === 'rocks') {
            <div class="choices">
              <button
                scButton="secondary"
                size="sm"
                type="button"
                (click)="tool.emit({ kind: 'rocky-area' })"
              >
                Rocky area
              </button>
            </div>
            <p class="sc-muted small">Draw an outline and it fills with rocks of varied sizes.</p>
          }
          <sc-catalogue-grid
            [items]="g.items"
            [units]="units()"
            [resolveUrl]="resolveUrl()"
            [favourites]="favourites()"
            [label]="g.name"
            emptyText="Nothing in this group yet."
            (added)="added.emit($event)"
            (favourite)="favourite.emit($event)"
          />
        </div>
      }
    }
  `,
})
export class HouseOutdoorPanel {
  readonly plot = input<HousePlot | null>(null);
  readonly items = input<readonly CatalogueItemResponse[]>([]);
  readonly level = input(0);
  readonly units = input<LengthUnits>('metric');
  readonly resolveUrl = input<(path: string) => string | null>((path) => path);
  readonly favourites = input<ReadonlySet<string>>(new Set());
  /** The house has a ground-floor plan with its scale set, to trace the plot on (PLAN section 21.2). */
  readonly canTrace = input(false);

  readonly tool = output<OutdoorTool>();
  readonly plotSize = output<{ widthMm: number; depthMm: number }>();
  readonly editPlot = output<void>();
  readonly groundMode = output<GroundMode>();
  readonly groundCover = output<GroundCover>();
  readonly tilt = output<{ towardsDeg: number; gradient: number }>();
  readonly smooth = output<void>();
  readonly added = output<string>();
  readonly favourite = output<string>();

  protected readonly covers = GROUND_COVERS;
  protected readonly coverNames = COVER_NAMES;
  protected readonly surfaceMaterials = SURFACE_MATERIALS;
  protected readonly surfaceNames = SURFACE_NAMES;
  protected readonly pathMaterials = PATH_MATERIALS;
  protected readonly pathNames = PATH_NAMES;
  protected readonly fenceStyles = FENCE_STYLES;
  protected readonly fenceNames = FENCE_NAMES;
  protected readonly colours = MATERIAL_COLOURS;
  protected readonly directions = DIRECTIONS;
  protected readonly steepnesses = STEEPNESS;

  protected readonly pools = POOLS;

  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly openedPage = signal<string | null>(null);
  /** The page behind a tile; null shows the tiles. Ground closes with the ground made flat. */
  protected readonly page = computed(() => {
    const id = this.openedPage();
    return id === 'ground' && this.plot()?.ground.mode !== 'sloped' ? null : id;
  });
  protected readonly areaCover = signal<GroundCover>('rock');
  protected readonly pointHeight = signal(1000);
  protected readonly direction = signal(90);
  protected readonly steepness = signal(10);
  protected readonly radius = signal(5000);
  protected readonly hillHeight = signal(2000);
  protected readonly surfaceShape = signal<'rectangle' | 'outline'>('rectangle');
  protected readonly pathWidth = signal(1000);
  protected readonly fenceStyle = signal<FenceStyle>('picket');
  protected readonly fenceHeight = signal(1200);

  protected readonly rectangular = computed(() => {
    const outline = this.plot()?.outline ?? [];
    return outline.length === 4 && isAxisRectangle(outline);
  });

  protected readonly plotDims = computed(() => {
    const outline = this.plot()?.outline ?? [];
    if (outline.length === 0) return { width: 0, depth: 0 };
    const xs = outline.map((p) => p.x);
    const ys = outline.map((p) => p.y);
    return { width: Math.max(...xs) - Math.min(...xs), depth: Math.max(...ys) - Math.min(...ys) };
  });

  protected readonly area = computed(() => {
    const m2 = plotAreaM2(this.plot()?.outline ?? []);
    return this.units() === 'imperial'
      ? `${Math.round(m2 * 10.7639).toLocaleString('en')} sq ft`
      : `${(Math.round(m2 * 10) / 10).toLocaleString('en')} m²`;
  });

  /** Each group's active catalogue items, in the group's order. */
  protected readonly groupItems = computed(() => {
    const byId = new Map(this.items().map((i) => [i.id, i]));
    return new Map(
      OUTDOOR_GROUPS.map((g) => [
        g.id,
        g.itemIds.flatMap((id) => {
          const item = byId.get(id);
          return item && item.isActive ? [item] : [];
        }),
      ]),
    );
  });

  /** The catalogue groups shown after the built groups (Pool and water sits with the pools). */
  protected readonly itemGroups = computed(() =>
    OUTDOOR_GROUPS.filter((g) => g.id !== 'water').map((g) => ({
      id: g.id,
      name: g.name,
      items: this.groupItems().get(g.id) ?? [],
    })),
  );

  /** The tiles, by what they are for. */
  protected readonly home = computed((): { title: string; tiles: HomeTile[] }[] => [
    {
      title: 'Plot and ground',
      tiles: [
        { id: 'plot', name: 'Plot', icon: 'plot' },
        ...(this.plot()?.ground.mode === 'sloped'
          ? [{ id: 'ground', name: 'Ground', icon: 'ground' } as const]
          : []),
      ],
    },
    {
      title: 'Garden',
      tiles: [
        { id: 'surfaces', name: 'Surfaces', texture: this.texture('lawn') },
        { id: 'paths', name: 'Paths and driveways', icon: 'path' },
        { id: 'fences', name: 'Fences, walls and hedges', icon: 'fence' },
        { id: 'pools', name: 'Pools and water', icon: 'pool:rounded' },
      ],
    },
    {
      title: 'Plants and objects',
      tiles: this.itemGroups().map((g) => {
        const thumbnail = g.items.find((i) => i.thumbnailUrl)?.thumbnailUrl;
        return { id: g.id, name: g.name, picture: thumbnail ? this.resolveUrl()(thumbnail) : null };
      }),
    },
  ]);

  protected readonly pageTitle = computed(
    () =>
      this.home()
        .flatMap((h) => h.tiles)
        .find((t) => t.id === this.page())?.name ?? null,
  );

  protected openPage(id: string): void {
    this.openedPage.set(id);
    // Focus follows into the page, and back to its tile, for keyboard and screen reader users.
    this.focusNext('#sc-outdoor-page');
  }

  protected closePage(): void {
    const id = this.page();
    this.openedPage.set(null);
    this.focusNext(`.tile[data-page="${id}"]`);
  }

  private focusNext(selector: string): void {
    afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus(), {
      injector: this.injector,
    });
  }

  protected texture(material: SurfaceMaterial | PathMaterial): string {
    return `url("${PLANNER_ASSET_BASE}${TEXTURES[material]}/color.webp")`;
  }

  protected text(event: Event): string {
    return (event.target as HTMLInputElement | HTMLSelectElement).value;
  }
}
