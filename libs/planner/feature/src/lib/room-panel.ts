import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import {
  area,
  formatArea,
  GEOMETRY_LIMITS,
  type LengthUnits,
  ROOM_SHAPES,
  roomShapeOutline,
  roomSize,
  type RoomShape,
} from '@spacecraft/planner/engine';
import { LengthField } from '@spacecraft/planner/floorplan';
import type { RoomGeometry } from '@spacecraft/shared/models';
import { Button } from '@spacecraft/shared/ui';

export const SHAPE_LABELS: Readonly<Record<RoomShape, string>> = {
  rectangle: 'Rectangle',
  l: 'L-shape',
  t: 'T-shape',
  u: 'U-shape',
  'cut-corner': 'Cut corner',
  angled: 'Angled',
};

/** Each shape drawn small for its button, 4 m by 3 m, y flipped for SVG (viewBox -200 -3200 4400 3400). */
export const SHAPE_TILES = ROOM_SHAPES.map((shape) => ({
  shape,
  label: SHAPE_LABELS[shape],
  points: roomShapeOutline(shape, 4000, 3000)
    .map((p) => `${p.x},${-p.y}`)
    .join(' '),
}));

/**
 * Build → Room (ADR-121, PLAN 17.1 and 18.4): a shape that keeps the room's width and length, the size and ceiling
 * height typed in, a reminder that walls drag in the plan and 3D views, and the two clean-ups, Move inside and Tidy
 * duplicates. Dimension lines are on the toolbar (Measure).
 */
@Component({
  selector: 'sc-room-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Button, LengthField],
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: var(--sc-space-3, 0.75rem);
    }
    h4 {
      margin: var(--sc-space-2, 0.5rem) 0 0;
      font-family: var(--sc-font-sans, sans-serif);
      font-size: var(--sc-text-sm, 0.875rem);
      font-weight: 600;
    }
    .small {
      margin: 0;
      font-size: var(--sc-text-sm, 0.875rem);
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: var(--sc-space-2, 0.5rem);
    }
    .shapes {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: var(--sc-space-2, 0.5rem);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .shape {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 0.25rem;
      width: 100%;
      padding: var(--sc-space-2, 0.5rem) var(--sc-space-1, 0.25rem);
      border: var(--sc-border-width) solid var(--sc-color-border);
      border-radius: var(--sc-radius-md, 8px);
      background: var(--sc-color-surface);
      color: var(--sc-color-text);
      font: inherit;
      font-size: var(--sc-text-xs, 0.75rem);
      cursor: pointer;
    }
    .shape svg {
      width: 100%;
      height: 2.5rem;
    }
    .shape polygon {
      fill: var(--sc-color-surface-sunken);
      stroke: var(--sc-color-text);
      stroke-width: 1.5;
      vector-effect: non-scaling-stroke;
    }
    .shape:focus-visible {
      outline: none;
      box-shadow: var(--sc-focus-ring);
    }
    @media (hover: hover) {
      .shape:hover {
        border-color: var(--sc-color-accent-strong);
      }
    }
  `,
  template: `
    <h4>Shape</h4>
    <ul class="shapes" aria-label="Room shapes">
      @for (s of shapes; track s.shape) {
        <li>
          <button
            class="shape"
            type="button"
            [attr.aria-label]="'Make the room ' + s.label"
            (click)="shaped.emit(s.shape)"
          >
            <svg viewBox="-200 -3200 4400 3400" aria-hidden="true" preserveAspectRatio="xMidYMid meet">
              <polygon [attr.points]="s.points" />
            </svg>
            {{ s.label }}
          </button>
        </li>
      }
    </ul>
    <p class="sc-muted small">
      A shape keeps the room's width and length. Doors and windows move to the wall on the same side; any that
      don't fit are removed, and Undo brings them back.
    </p>

    <h4>Size</h4>
    <p class="sc-muted small">
      Drag a wall in the plan or the 3D view to move it, or type the room's size. Furniture keeps its size;
      pieces standing against a wall move with it.
    </p>
    <sc-length-field
      label="Width, west to east"
      [valueMm]="size().widthMm"
      [units]="units()"
      [minMm]="minWall"
      [maxMm]="maxCoordinate"
      (committed)="resized.emit({ axis: 'width', sizeMm: $event })"
    />
    <sc-length-field
      label="Length, south to north"
      [valueMm]="size().lengthMm"
      [units]="units()"
      [minMm]="minWall"
      [maxMm]="maxCoordinate"
      (committed)="resized.emit({ axis: 'length', sizeMm: $event })"
    />
    <p class="sc-muted small">The east or north walls move. Floor area: {{ area() }}.</p>
    <sc-length-field
      label="Ceiling height"
      [valueMm]="geometry().ceilingHeightMm"
      [units]="units()"
      [minMm]="minCeiling"
      [maxMm]="maxCeiling"
      (committed)="ceiling.emit($event)"
    />

    <h4>Tidy up</h4>
    <div class="actions">
      <button
        scButton="secondary"
        size="sm"
        type="button"
        [disabled]="outsideCount() === 0"
        (click)="moveInside.emit()"
      >
        Move inside{{ outsideCount() ? ' (' + outsideCount() + ')' : '' }}
      </button>
      <button
        scButton="secondary"
        size="sm"
        type="button"
        [disabled]="duplicateCount() === 0"
        (click)="tidy.emit()"
      >
        Tidy duplicates{{ duplicateCount() ? ' (' + duplicateCount() + ')' : '' }}
      </button>
    </div>
    <p class="sc-muted small">
      Move inside brings back furniture standing outside the walls. Tidy duplicates removes extra copies of
      the same piece placed in nearly the same spot.
    </p>
  `,
})
export class RoomPanel {
  readonly geometry = input.required<RoomGeometry>();
  readonly units = input<LengthUnits>('metric');
  readonly outsideCount = input(0);
  /** Extra copies Tidy duplicates would remove. */
  readonly duplicateCount = input(0);

  readonly resized = output<{ axis: 'width' | 'length'; sizeMm: number }>();
  readonly shaped = output<RoomShape>();
  readonly ceiling = output<number>();
  readonly moveInside = output<void>();
  readonly tidy = output<void>();

  protected readonly shapes = SHAPE_TILES;
  protected readonly minCeiling = GEOMETRY_LIMITS.minCeilingHeightMm;
  protected readonly maxCeiling = GEOMETRY_LIMITS.maxCeilingHeightMm;
  protected readonly minWall = GEOMETRY_LIMITS.minWallLengthMm;
  protected readonly maxCoordinate = GEOMETRY_LIMITS.maxCoordinateMm;
  protected readonly size = computed(() => roomSize(this.geometry()));
  protected readonly area = computed(() => formatArea(Math.abs(area(this.geometry().corners)), this.units()));
}
