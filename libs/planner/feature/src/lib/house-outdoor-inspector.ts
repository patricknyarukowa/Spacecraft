import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { LucideCopy, LucidePlus, LucideTrash2 } from '@lucide/angular';
import {
  FENCE_STYLES,
  type GardenFence,
  type GardenKind,
  type GardenPath,
  type GardenPool,
  type GardenSurface,
  GATE_TYPES,
  type GateType,
  type HeightPoint,
  type HousePlot,
  type LengthUnits,
  lineLength,
  nextGardenId,
  OUTDOOR_LIMITS,
  PATH_MATERIALS,
  plotAreaM2,
  POOL_SURROUNDS,
  SURFACE_MATERIALS,
  type HouseGarden,
} from '@spacecraft/planner/engine';
import { LengthField } from '@spacecraft/planner/floorplan';
import { Button, FormField, Input } from '@spacecraft/shared/ui';
import {
  COVER_NAMES,
  FENCE_NAMES,
  GATE_NAMES,
  PAINTED_FENCES,
  PATH_NAMES,
  POOL_SHAPE_NAMES,
  SURFACE_NAMES,
  SURROUND_NAMES,
} from './outdoor-names';

/** One of the garden's shapes, with its kind. */
export type GardenShape =
  | { readonly kind: 'surfaces'; readonly element: GardenSurface }
  | { readonly kind: 'paths'; readonly element: GardenPath }
  | { readonly kind: 'fences'; readonly element: GardenFence }
  | { readonly kind: 'pools'; readonly element: GardenPool };

/** A changed shape; `mergeKey` makes typing in one field one undo step. */
export interface GardenShapeChange {
  readonly shape: GardenShape;
  readonly mergeKey: string | null;
}

/**
 * The house editor's side bar outdoors (PLAN sections 21.2 to 21.4): the plot (its corners and areas of other ground),
 * a height point, or a surface, path, fence (with its gates) or pool. Every change goes out as an event; the editor
 * applies it through the house store, which refuses what the garden can't take and says why.
 */
@Component({
  selector: 'sc-house-outdoor-inspector',
  imports: [Button, FormField, Input, LengthField, LucideCopy, LucidePlus, LucideTrash2],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: grid;
      gap: var(--sc-space-3);
    }
    h3,
    h4 {
      margin: 0;
      font-size: var(--sc-text-base, 1rem);
    }
    h4 {
      font-size: var(--sc-text-sm, 0.875rem);
    }
    .small {
      margin: 0;
      font-size: var(--sc-text-sm, 0.875rem);
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: var(--sc-space-2);
    }
    .list {
      display: grid;
      gap: var(--sc-space-1);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .list li {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--sc-space-2);
      font-size: var(--sc-text-sm, 0.875rem);
    }
    .gate {
      display: grid;
      gap: var(--sc-space-2);
      padding: var(--sc-space-2);
      border: var(--sc-border-width) solid var(--sc-color-border);
      border-radius: var(--sc-radius-md);
    }
    .check {
      display: flex;
      align-items: center;
      gap: var(--sc-space-2);
      font-size: var(--sc-text-sm, 0.875rem);
    }
  `,
  template: `
    @if (plot(); as p) {
      <h3>The plot</h3>
      <p class="small" data-testid="plot-summary">
        {{ area() }}, {{ p.outline.length }} corners. Drag a corner or a side in the plan; the + on a side
        adds a corner. Sides snap to 100 mm and square up.
      </p>
      <h4>Corners</h4>
      <ul class="list">
        @for (c of p.outline; track $index) {
          <li>
            Corner {{ $index + 1 }}
            <button
              scButton="ghost"
              size="sm"
              type="button"
              [disabled]="p.outline.length <= minCorners"
              [attr.aria-label]="'Remove corner ' + ($index + 1)"
              (click)="removeCorner.emit($index)"
            >
              <svg lucideTrash2 aria-hidden="true"></svg>
            </button>
          </li>
        }
      </ul>
      @if (p.ground.areas.length) {
        <h4>Areas of other ground</h4>
        <ul class="list">
          @for (a of p.ground.areas; track a.id) {
            <li>
              {{ coverNames[a.cover] }} ({{ areaOf(a.outline) }})
              <button
                scButton="ghost"
                size="sm"
                type="button"
                [attr.aria-label]="'Remove the ' + coverNames[a.cover].toLowerCase() + ' area'"
                (click)="removeArea.emit(a.id)"
              >
                <svg lucideTrash2 aria-hidden="true"></svg>
              </button>
            </li>
          }
        </ul>
      }
    } @else if (height(); as h) {
      <h3>Height point</h3>
      <sc-length-field
        label="Height above the ground floor"
        [valueMm]="h.heightMm"
        [units]="units()"
        [minMm]="limits.minHeightMm"
        [maxMm]="limits.maxHeightMm"
        (committed)="heightChanged.emit($event)"
      />
      <p class="sc-muted small">Below the ground floor is negative. Drag the point in the plan to move it.</p>
      <div class="actions">
        <button scButton="secondary" size="sm" type="button" (click)="removed.emit()">
          <svg lucideTrash2 aria-hidden="true"></svg> Remove
        </button>
      </div>
    } @else if (shape(); as s) {
      @switch (s.kind) {
        @case ('surfaces') {
          @let g = asSurface(s);
          <h3>{{ surfaceNames[g.material] }}</h3>
          <p class="small">{{ areaOf(g.outline) }}. Drag it in the plan to move it.</p>
          <sc-form-field label="Material">
            <select
              scInput
              [value]="g.material"
              (change)="changeSurface(g, { material: $any(text($event)) })"
            >
              @for (m of surfaceMaterials; track m) {
                <option [value]="m" [selected]="m === g.material">{{ surfaceNames[m] }}</option>
              }
            </select>
          </sc-form-field>
          @if (g.material === 'decking') {
            <sc-length-field
              label="Raised (0 lies on the ground)"
              [valueMm]="g.raisedMm"
              [units]="units()"
              [minMm]="0"
              [maxMm]="limits.maxRaisedMm"
              (committed)="changeSurface(g, { raisedMm: $event }, 'raised')"
            />
          }
          @if (g.material === 'soil') {
            <label class="check">
              <input
                type="checkbox"
                [checked]="g.edging"
                (change)="changeSurface(g, { edging: checked($event) })"
              />
              Edging round the bed
            </label>
          }
        }
        @case ('paths') {
          @let g = asPath(s);
          <h3>{{ pathNames[g.material] }} path</h3>
          <p class="small">{{ length(g.points) }} long. Drag it in the plan to move it.</p>
          <sc-form-field label="Material">
            <select scInput [value]="g.material" (change)="changePath(g, { material: $any(text($event)) })">
              @for (m of pathMaterials; track m) {
                <option [value]="m" [selected]="m === g.material">{{ pathNames[m] }}</option>
              }
            </select>
          </sc-form-field>
          <sc-length-field
            label="Width"
            [valueMm]="g.widthMm"
            [units]="units()"
            [minMm]="limits.minPathWidthMm"
            [maxMm]="limits.maxPathWidthMm"
            (committed)="changePath(g, { widthMm: $event }, 'width')"
          />
        }
        @case ('fences') {
          @let g = asFence(s);
          <h3>{{ fenceNames[g.style] }}</h3>
          <p class="small">{{ length(g.points) }} long. Drag it in the plan to move it.</p>
          <sc-form-field label="Style">
            <select scInput [value]="g.style" (change)="changeFence(g, { style: $any(text($event)) })">
              @for (f of fenceStyles; track f) {
                <option [value]="f" [selected]="f === g.style">{{ fenceNames[f] }}</option>
              }
            </select>
          </sc-form-field>
          <sc-length-field
            label="Height"
            [valueMm]="g.heightMm"
            [units]="units()"
            [minMm]="limits.minFenceHeightMm"
            [maxMm]="limits.maxFenceHeightMm"
            (committed)="changeFence(g, { heightMm: $event }, 'height')"
          />
          @if (painted.has(g.style)) {
            <sc-form-field label="Colour">
              <input
                scInput
                type="color"
                [value]="g.colour"
                (change)="changeFence(g, { colour: text($event).toUpperCase() })"
              />
            </sc-form-field>
          }
          <h4>Gates</h4>
          @for (gate of g.gates; track gate.id) {
            <div class="gate" role="group" [attr.aria-label]="gateNames[gate.type]">
              <sc-form-field label="Gate">
                <select
                  scInput
                  [value]="gate.type"
                  (change)="changeGate(g, gate.id, { type: $any(text($event)) })"
                >
                  @for (t of gateTypes; track t) {
                    <option [value]="t" [selected]="t === gate.type">{{ gateNames[t] }}</option>
                  }
                </select>
              </sc-form-field>
              <sc-length-field
                label="Centre, along the fence"
                [valueMm]="gate.atMm"
                [units]="units()"
                [minMm]="0"
                [maxMm]="lineLengthMm(g.points)"
                (committed)="changeGate(g, gate.id, { atMm: $event })"
              />
              <sc-length-field
                label="Width"
                [valueMm]="gate.widthMm"
                [units]="units()"
                [minMm]="limits.minGateWidthMm"
                [maxMm]="limits.maxGateWidthMm"
                (committed)="changeGate(g, gate.id, { widthMm: $event })"
              />
              <div class="actions">
                <button scButton="ghost" size="sm" type="button" (click)="removeGate(g, gate.id)">
                  <svg lucideTrash2 aria-hidden="true"></svg> Remove gate
                </button>
              </div>
            </div>
          }
          <div class="actions">
            <select
              scInput
              aria-label="Gate to add"
              [value]="newGate()"
              (change)="newGate.set($any(text($event)))"
            >
              @for (t of gateTypes; track t) {
                <option [value]="t" [selected]="t === newGate()">{{ gateNames[t] }}</option>
              }
            </select>
            <button
              scButton="secondary"
              size="sm"
              type="button"
              [disabled]="g.gates.length >= limits.maxGates"
              (click)="addGate(g)"
              data-testid="add-gate"
            >
              <svg lucidePlus aria-hidden="true"></svg> Add gate
            </button>
          </div>
        }
        @case ('pools') {
          @let g = asPool(s);
          <h3>{{ g.kind === 'pond' ? 'Pond' : 'Pool' }}</h3>
          <sc-form-field label="Kind">
            <select scInput [value]="g.kind" (change)="changePool(g, { kind: $any(text($event)) })">
              <option value="pool" [selected]="g.kind === 'pool'">Pool</option>
              <option value="pond" [selected]="g.kind === 'pond'">Pond (natural edge)</option>
            </select>
          </sc-form-field>
          @if (g.shape !== 'outline') {
            <sc-form-field label="Shape">
              <select scInput [value]="g.shape" (change)="changePool(g, { shape: $any(text($event)) })">
                @for (sh of presetShapes; track sh) {
                  <option [value]="sh" [selected]="sh === g.shape">{{ shapeNames[sh] }}</option>
                }
              </select>
            </sc-form-field>
            <sc-length-field
              label="Width"
              [valueMm]="g.widthMm"
              [units]="units()"
              [minMm]="limits.minPoolSideMm"
              [maxMm]="limits.maxPoolSideMm"
              (committed)="changePool(g, { widthMm: $event }, 'width')"
            />
            <sc-length-field
              label="Length"
              [valueMm]="g.lengthMm"
              [units]="units()"
              [minMm]="limits.minPoolSideMm"
              [maxMm]="limits.maxPoolSideMm"
              (committed)="changePool(g, { lengthMm: $event }, 'length')"
            />
            <sc-form-field label="Turn (degrees)">
              <input
                scInput
                type="number"
                min="0"
                max="359"
                step="15"
                [value]="g.rotationDeg"
                (change)="changePool(g, { rotationDeg: (((+text($event) || 0) % 360) + 360) % 360 }, 'turn')"
              />
            </sc-form-field>
          } @else {
            <p class="small">A drawn pool: drag it in the plan to move it.</p>
          }
          <sc-length-field
            label="Depth"
            [valueMm]="g.depthMm"
            [units]="units()"
            [minMm]="limits.minPoolDepthMm"
            [maxMm]="limits.maxPoolDepthMm"
            (committed)="changePool(g, { depthMm: $event }, 'depth')"
          />
          <label class="check">
            <input
              type="checkbox"
              [checked]="g.deepEndMm !== null"
              (change)="changePool(g, { deepEndMm: checked($event) ? limits.maxPoolDepthMm : null })"
            />
            A deeper end
          </label>
          @if (g.deepEndMm !== null) {
            <sc-length-field
              label="Deep end"
              [valueMm]="g.deepEndMm"
              [units]="units()"
              [minMm]="g.depthMm"
              [maxMm]="limits.maxPoolDepthMm"
              (committed)="changePool(g, { deepEndMm: $event }, 'deep')"
            />
          }
          @if (g.kind === 'pool') {
            <sc-length-field
              label="Surround width"
              [valueMm]="g.surroundMm"
              [units]="units()"
              [minMm]="0"
              [maxMm]="limits.maxSurroundMm"
              (committed)="changePool(g, { surroundMm: $event }, 'surround')"
            />
            <sc-form-field label="Surround">
              <select scInput [value]="g.surround" (change)="changePool(g, { surround: $any(text($event)) })">
                @for (m of surrounds; track m) {
                  <option [value]="m" [selected]="m === g.surround">{{ surroundNames[m] }}</option>
                }
              </select>
            </sc-form-field>
          }
          @if (sloped()) {
            <sc-length-field
              label="Water level (rim) above the ground floor"
              [valueMm]="g.rimMm"
              [units]="units()"
              [minMm]="limits.minHeightMm"
              [maxMm]="limits.maxHeightMm"
              (committed)="changePool(g, { rimMm: $event }, 'rim')"
            />
          }
        }
      }
      <div class="actions">
        <button scButton="secondary" size="sm" type="button" (click)="duplicated.emit()">
          <svg lucideCopy aria-hidden="true"></svg> Duplicate
        </button>
        <button scButton="secondary" size="sm" type="button" (click)="removed.emit()">
          <svg lucideTrash2 aria-hidden="true"></svg> Delete
        </button>
      </div>
      @if (warning(); as w) {
        <p class="small" role="note">{{ w }}</p>
      }
    }
  `,
})
export class HouseOutdoorInspector {
  /** The plot, when it is selected. */
  readonly plot = input<HousePlot | null>(null);
  readonly height = input<HeightPoint | null>(null);
  readonly shape = input<GardenShape | null>(null);
  readonly garden = input<HouseGarden | null>(null);
  readonly sloped = input(false);
  readonly warning = input<string | null>(null);
  readonly units = input<LengthUnits>('metric');

  readonly removeCorner = output<number>();
  readonly removeArea = output<string>();
  readonly heightChanged = output<number>();
  readonly changed = output<GardenShapeChange>();
  readonly duplicated = output<void>();
  readonly removed = output<void>();

  protected readonly limits = OUTDOOR_LIMITS;
  protected readonly minCorners = OUTDOOR_LIMITS.minPlotCorners;
  protected readonly coverNames = COVER_NAMES;
  protected readonly surfaceMaterials = SURFACE_MATERIALS;
  protected readonly surfaceNames = SURFACE_NAMES;
  protected readonly pathMaterials = PATH_MATERIALS;
  protected readonly pathNames = PATH_NAMES;
  protected readonly fenceStyles = FENCE_STYLES;
  protected readonly fenceNames = FENCE_NAMES;
  protected readonly painted = PAINTED_FENCES;
  protected readonly gateTypes = GATE_TYPES;
  protected readonly gateNames = GATE_NAMES;
  protected readonly presetShapes = ['rectangle', 'rounded', 'oval'] as const;
  protected readonly shapeNames = POOL_SHAPE_NAMES;
  protected readonly surrounds = POOL_SURROUNDS;
  protected readonly surroundNames = SURROUND_NAMES;

  protected readonly newGate = signal<GateType>('single');

  protected readonly area = computed(() => this.areaOf(this.plot()?.outline ?? []));

  protected areaOf(outline: readonly { x: number; y: number }[]): string {
    const m2 = plotAreaM2(outline);
    return this.units() === 'imperial'
      ? `${Math.round(m2 * 10.7639).toLocaleString('en')} sq ft`
      : `${(Math.round(m2 * 10) / 10).toLocaleString('en')} m²`;
  }

  protected lineLengthMm(points: readonly { x: number; y: number }[]): number {
    return Math.round(lineLength(points));
  }

  protected length(points: readonly { x: number; y: number }[]): string {
    const mm = lineLength(points);
    return this.units() === 'imperial'
      ? `${Math.round(mm / 304.8).toLocaleString('en')} ft`
      : `${(Math.round(mm / 100) / 10).toLocaleString('en')} m`;
  }

  protected asSurface(s: GardenShape): GardenSurface {
    return s.element as GardenSurface;
  }
  protected asPath(s: GardenShape): GardenPath {
    return s.element as GardenPath;
  }
  protected asFence(s: GardenShape): GardenFence {
    return s.element as GardenFence;
  }
  protected asPool(s: GardenShape): GardenPool {
    return s.element as GardenPool;
  }

  private emit(kind: GardenKind, element: GardenShape['element'], field: string | null): void {
    this.changed.emit({
      shape: { kind, element } as GardenShape,
      mergeKey: field ? `garden:${element.id}:${field}` : null,
    });
  }

  protected changeSurface(
    g: GardenSurface,
    patch: Partial<GardenSurface>,
    field: string | null = null,
  ): void {
    const next = { ...g, ...patch };
    // Only decking is raised; only a flower bed has an edging.
    this.emit(
      'surfaces',
      {
        ...next,
        raisedMm: next.material === 'decking' ? next.raisedMm : 0,
        edging: next.material === 'soil' && next.edging,
      },
      field,
    );
  }

  protected changePath(g: GardenPath, patch: Partial<GardenPath>, field: string | null = null): void {
    this.emit('paths', { ...g, ...patch }, field);
  }

  protected changeFence(g: GardenFence, patch: Partial<GardenFence>, field: string | null = null): void {
    this.emit('fences', { ...g, ...patch }, field);
  }

  protected changeGate(g: GardenFence, id: string, patch: Partial<GardenFence['gates'][number]>): void {
    this.emit(
      'fences',
      { ...g, gates: g.gates.map((gate) => (gate.id === id ? { ...gate, ...patch } : gate)) },
      null,
    );
  }

  protected removeGate(g: GardenFence, id: string): void {
    this.emit('fences', { ...g, gates: g.gates.filter((gate) => gate.id !== id) }, null);
  }

  /** A gate in the middle of the fence, of the type picked. */
  protected addGate(g: GardenFence): void {
    const garden = this.garden();
    const type = this.newGate();
    const widthMm = type === 'sliding' ? 4000 : type === 'double' ? 2400 : 1000;
    const id = garden ? nextGardenId(garden, 'gates') : `ga${g.gates.length + 1}`;
    this.emit(
      'fences',
      { ...g, gates: [...g.gates, { id, type, atMm: Math.round(lineLength(g.points) / 2), widthMm }] },
      null,
    );
  }

  protected changePool(g: GardenPool, patch: Partial<GardenPool>, field: string | null = null): void {
    const next = { ...g, ...patch };
    this.emit(
      'pools',
      { ...next, deepEndMm: next.deepEndMm === null ? null : Math.max(next.deepEndMm, next.depthMm) },
      field,
    );
  }

  protected text(event: Event): string {
    return (event.target as HTMLInputElement | HTMLSelectElement).value;
  }

  protected checked(event: Event): boolean {
    return (event.target as HTMLInputElement).checked;
  }
}
