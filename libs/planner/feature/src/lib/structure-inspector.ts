import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { LucideEye, LucideEyeOff, LucidePaintRoller, LucideTrash2 } from '@lucide/angular';
import {
  area,
  formatArea,
  GEOMETRY_LIMITS,
  isOpenWall,
  type LengthUnits,
  openingName,
  wallFrame,
  wallOutsideLength,
} from '@spacecraft/planner/engine';
import { LengthField } from '@spacecraft/planner/floorplan';
import type { RoomGeometry } from '@spacecraft/shared/models';
import { Button } from '@spacecraft/shared/ui';
import { OpeningList, type OpeningRow } from './opening-list';

/** What the wall, opening or room bar shows (ADR-132): a wall (room or interior), a door or window, or the room. */
export type StructureSelection =
  | { readonly kind: 'wall'; readonly id: string }
  | { readonly kind: 'opening'; readonly id: string }
  | { readonly kind: 'room' };

/**
 * The selected wall or room (PLAN 18.4, ADR-132). A wall: Remove, its inside and outside length, thickness, Paint and
 * Hide in 3D. The room: its area, ceiling height, Floor, Paint all walls, and its doors and windows.
 */
@Component({
  selector: 'sc-structure-inspector',
  imports: [Button, LengthField, LucideEye, LucideEyeOff, LucidePaintRoller, LucideTrash2, OpeningList],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: var(--sc-space-4);
    }
    h2 {
      margin: 0;
      font-size: var(--sc-text-lg, 1.125rem);
    }
    .meta {
      margin: var(--sc-space-1) 0 0;
      font-size: var(--sc-text-sm, 0.875rem);
    }
    .sizes {
      display: grid;
      gap: var(--sc-space-2);
    }
    .row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--sc-space-2);
    }
    dl {
      display: grid;
      grid-template-columns: auto 1fr;
      gap: var(--sc-space-1) var(--sc-space-3);
      margin: 0;
      font-size: var(--sc-text-sm, 0.875rem);
    }
    dt {
      color: var(--sc-color-text-muted);
    }
    dd {
      margin: 0;
    }
  `,
  template: `
    @if (wall(); as w) {
      <div>
        <h2>{{ w.name }}</h2>
        <p class="meta sc-muted">
          {{ w.interior ? 'A wall inside the room.' : 'One of the room’s walls.' }} Drag it on the plan, or in
          3D with Build open.
        </p>
      </div>
      <div class="row">
        <button scButton="danger" size="sm" type="button" (click)="removed.emit(w.id)">
          <svg lucideTrash2 aria-hidden="true"></svg> {{ w.interior ? 'Delete wall' : 'Remove wall' }}
        </button>
      </div>
      @if (!w.interior) {
        <p class="meta sc-muted">
          Removing it opens the room on this side. The floor keeps its shape, and you can put the wall back.
        </p>
      }
      <div class="sizes">
        <sc-length-field
          [label]="w.interior ? 'Length' : 'Inside length'"
          [valueMm]="w.lengthMm"
          [units]="units()"
          [minMm]="limits.minWallLengthMm"
          [maxMm]="limits.maxCoordinateMm"
          (committed)="lengthChanged.emit({ wallId: w.id, lengthMm: $event })"
        />
        @if (w.outsideMm !== null) {
          <sc-length-field
            label="Outside length"
            [valueMm]="w.outsideMm"
            [units]="units()"
            [minMm]="limits.minWallLengthMm"
            [maxMm]="limits.maxCoordinateMm"
            (committed)="lengthChanged.emit({ wallId: w.id, lengthMm: $event - (w.outsideMm - w.lengthMm) })"
          />
        }
        <sc-length-field
          label="Thickness"
          [valueMm]="w.thicknessMm"
          [units]="units()"
          [minMm]="limits.minWallThicknessMm"
          [maxMm]="limits.maxWallThicknessMm"
          (committed)="thicknessChanged.emit({ wallId: w.id, thicknessMm: $event })"
        />
      </div>
      <div class="row">
        <button scButton="secondary" size="sm" type="button" (click)="painting.emit(w.id)">
          <svg lucidePaintRoller aria-hidden="true"></svg> Paint
        </button>
        <button
          scButton="secondary"
          size="sm"
          type="button"
          [attr.aria-pressed]="hidden()"
          (click)="hide.emit({ wallId: w.id, hidden: !hidden() })"
        >
          @if (hidden()) {
            <svg lucideEye aria-hidden="true"></svg> Show in 3D
          } @else {
            <svg lucideEyeOff aria-hidden="true"></svg> Hide in 3D
          }
        </button>
      </div>
    } @else if (selection()?.kind === 'room') {
      <div>
        <h2>{{ roomName() }}</h2>
        <p class="meta sc-muted">Select a wall to change it, or open Build for the room’s shape and size.</p>
      </div>
      <dl>
        <dt>Floor area</dt>
        <dd>{{ areaText() }}</dd>
        <dt>Walls</dt>
        <dd>{{ wallCount() }}</dd>
      </dl>
      <sc-length-field
        label="Ceiling height"
        [valueMm]="geometry().ceilingHeightMm"
        [units]="units()"
        [minMm]="limits.minCeilingHeightMm"
        [maxMm]="limits.maxCeilingHeightMm"
        (committed)="ceiling.emit($event)"
      />
      <div class="row">
        <button scButton="secondary" size="sm" type="button" (click)="floor.emit()">Floor</button>
        <button scButton="secondary" size="sm" type="button" (click)="painting.emit(null)">
          <svg lucidePaintRoller aria-hidden="true"></svg> Paint all walls
        </button>
        <button scButton="ghost" size="sm" type="button" (click)="build.emit()">Shape and size</button>
      </div>
      <sc-opening-list
        [rows]="openings()"
        (picked)="openingPicked.emit($event)"
        (removed)="openingRemoved.emit($event)"
      />
      <p class="meta sc-muted">
        This room is the whole project, so it can't be deleted here: delete the project on its own page.
      </p>
    }
  `,
})
export class StructureInspector {
  readonly selection = input.required<StructureSelection | null>();
  readonly geometry = input.required<RoomGeometry>();
  readonly units = input<LengthUnits>('metric');
  readonly roomName = input('Room');
  /** The selected wall is hidden in 3D (for this visit only). */
  readonly hidden = input(false);

  readonly lengthChanged = output<{ wallId: string; lengthMm: number }>();
  readonly thicknessChanged = output<{ wallId: string; thicknessMm: number }>();
  /** Paint a wall, or all walls (null). */
  readonly painting = output<string | null>();
  readonly hide = output<{ wallId: string; hidden: boolean }>();
  readonly removed = output<string>();
  /** A door or window chosen, or removed, in the room's list. */
  readonly openingPicked = output<string>();
  readonly openingRemoved = output<string>();
  readonly ceiling = output<number>();
  readonly floor = output<void>();
  readonly build = output<void>();

  protected readonly limits = GEOMETRY_LIMITS;

  protected readonly wall = computed(() => {
    const s = this.selection();
    if (s?.kind !== 'wall') return null;
    const g = this.geometry();
    const frame = wallFrame(g, s.id);
    if (frame) {
      return {
        id: s.id,
        name: `Wall ${frame.index + 1}`,
        interior: false,
        lengthMm: Math.round(frame.length),
        outsideMm: wallOutsideLength(g, s.id),
        thicknessMm: frame.wall.thicknessMm,
      };
    }
    const walls = g.interiorWalls ?? [];
    const index = walls.findIndex((w) => w.id === s.id);
    const w = walls[index];
    if (!w) return null;
    return {
      id: s.id,
      name: `Inside wall ${index + 1}`,
      interior: true,
      lengthMm: Math.round(Math.hypot(w.to.x - w.from.x, w.to.y - w.from.y)),
      outsideMm: null,
      thicknessMm: w.thicknessMm,
    };
  });

  protected readonly openings = computed((): OpeningRow[] => {
    const g = this.geometry();
    return g.openings.map((o) => {
      const wall = `wall ${g.walls.findIndex((w) => w.id === o.wallId) + 1}`;
      const removed = isOpenWall(g, o);
      return { key: o.id, name: removed ? `Removed ${wall}` : `${openingName(o)} in ${wall}`, removed };
    });
  });

  protected readonly wallCount = computed(
    () => this.geometry().walls.length + (this.geometry().interiorWalls?.length ?? 0),
  );

  protected readonly areaText = computed(() =>
    formatArea(Math.abs(area(this.geometry().corners)), this.units()),
  );
}
