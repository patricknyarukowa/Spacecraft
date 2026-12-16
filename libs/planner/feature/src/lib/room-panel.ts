import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { area, formatArea, GEOMETRY_LIMITS, type LengthUnits, roomSize } from '@spacecraft/planner/engine';
import { LengthField } from '@spacecraft/planner/floorplan';
import type { RoomGeometry } from '@spacecraft/shared/models';
import { Button } from '@spacecraft/shared/ui';

/**
 * The planner's Room tab (ADR-121, PLAN 17.1 and 17.5): the room's size typed in, a reminder that walls drag in the
 * plan and 3D views, the dimension-line tool, and the two clean-ups, Move inside and Tidy duplicates.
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
    h3 {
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
  `,
  template: `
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

    <h3>Dimension lines</h3>
    <p class="sc-muted small">
      In the plan, drag between any two points to measure them. Ends snap to corners, walls and furniture.
    </p>
    <div class="actions">
      <button
        scButton="secondary"
        size="sm"
        type="button"
        [attr.aria-pressed]="measuring()"
        (click)="measuringChange.emit(!measuring())"
      >
        {{ measuring() ? 'Stop measuring' : 'Draw dimension lines' }}
      </button>
      @if (measureCount() > 0) {
        <span class="sc-muted small">{{ measureCount() }} on this design</span>
      }
    </div>

    <h3>Tidy up</h3>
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
  readonly measuring = input(false);
  readonly measureCount = input(0);
  readonly outsideCount = input(0);
  /** Extra copies Tidy duplicates would remove. */
  readonly duplicateCount = input(0);

  readonly resized = output<{ axis: 'width' | 'length'; sizeMm: number }>();
  readonly measuringChange = output<boolean>();
  readonly moveInside = output<void>();
  readonly tidy = output<void>();

  protected readonly minWall = GEOMETRY_LIMITS.minWallLengthMm;
  protected readonly maxCoordinate = GEOMETRY_LIMITS.maxCoordinateMm;
  protected readonly size = computed(() => roomSize(this.geometry()));
  protected readonly area = computed(() => formatArea(Math.abs(area(this.geometry().corners)), this.units()));
}
