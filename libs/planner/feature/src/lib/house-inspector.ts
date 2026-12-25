import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { LucideRotateCw, LucideTrash2 } from '@lucide/angular';
import {
  formatLength,
  GEOMETRY_LIMITS,
  HANDRAILS,
  HOUSE_LIMITS,
  type HouseFloor,
  type HouseRoof,
  type HouseRoom,
  type HouseStair,
  type LengthUnits,
  ROOF_TYPES,
  type RoofType,
  roomSize,
  STAIR_TURNS,
  STAIR_TYPES,
  type StairType,
  stairPlan,
} from '@spacecraft/planner/engine';
import { LengthField } from '@spacecraft/planner/floorplan';
import { Button, FormField, Input } from '@spacecraft/shared/ui';
import { OpeningList, type OpeningRow } from './opening-list';

export const STAIR_NAMES: Record<StairType, string> = {
  straight: 'Straight',
  l: 'L-shaped (quarter turn)',
  u: 'U-shaped (half turn)',
  spiral: 'Spiral',
};

export const ROOF_NAMES: Record<RoofType, string> = {
  flat: 'Flat',
  shed: 'Shed (one slope)',
  gable: 'Gable (two slopes)',
  hip: 'Hip (four slopes)',
  pyramid: 'Pyramid',
};

const HANDRAIL_NAMES: Record<(typeof HANDRAILS)[number], string> = {
  none: 'None',
  left: 'Left',
  right: 'Right',
  both: 'Both sides',
};

/**
 * The house editor's side bar for a room, a stair or a roof (PLAN sections 20.1, 20.5 and 20.6). Every change goes
 * out as an event; the editor applies it through the house store, which refuses what the house can't take and says
 * why.
 */
@Component({
  selector: 'sc-house-inspector',
  imports: [Button, FormField, Input, LengthField, LucideRotateCw, LucideTrash2, OpeningList],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: grid;
      gap: var(--sc-space-3);
    }
    h3 {
      margin: 0;
      /* Clear of the side bar's close button. */
      padding-inline-end: var(--sc-space-8);
      font-size: var(--sc-text-lg, 1.125rem);
    }
    .row {
      display: flex;
      flex-wrap: wrap;
      gap: var(--sc-space-2);
    }
    .small {
      font-size: var(--sc-text-sm, 0.875rem);
      margin: 0;
    }
  `,
  template: `
    @if (insideWall(); as w) {
      <h3>{{ w.name }}</h3>
      <button scButton="danger" size="sm" type="button" (click)="removed.emit()">
        <svg lucideTrash2 aria-hidden="true"></svg> Remove wall
      </button>
      <sc-length-field
        label="Length"
        [valueMm]="w.lengthMm"
        [units]="units()"
        [minMm]="wallLimits.minWallLengthMm"
        [maxMm]="maxSide"
        (committed)="wallLength.emit($event)"
      />
      <sc-length-field
        label="Thickness"
        [valueMm]="w.thicknessMm"
        [units]="units()"
        [minMm]="wallLimits.minWallThicknessMm"
        [maxMm]="wallLimits.maxWallThicknessMm"
        (committed)="wallThickness.emit($event)"
      />
      <p class="sc-muted small">Drag the wall on the plan to move it.</p>
    } @else if (room(); as r) {
      <h3>{{ r.name }}</h3>
      <!-- First, not under the sizes, where it was easy to miss. -->
      <div class="row">
        <button scButton="secondary" size="sm" type="button" (click)="turned.emit()">
          <svg lucideRotateCw aria-hidden="true"></svg> Turn 90°
        </button>
        <button scButton="danger" size="sm" type="button" (click)="removed.emit()">
          <svg lucideTrash2 aria-hidden="true"></svg> Delete room
        </button>
      </div>
      <sc-opening-list
        [rows]="openings()"
        (picked)="openingPicked.emit($event)"
        (removed)="openingRemoved.emit($event)"
      />
      <sc-form-field label="Name">
        <input
          scInput
          type="text"
          maxlength="100"
          [value]="r.name"
          (change)="renamed.emit(text($event))"
          data-testid="room-name"
        />
      </sc-form-field>
      <sc-form-field label="Floor">
        <select scInput [value]="r.floorLevel" (change)="movedToFloor.emit(+text($event))">
          @for (f of floors(); track f.level) {
            <option [value]="f.level" [selected]="f.level === r.floorLevel">{{ f.name }}</option>
          }
        </select>
      </sc-form-field>
      @if (size(); as s) {
        <sc-length-field
          label="Width (west to east)"
          [valueMm]="s.widthMm"
          [units]="units()"
          [minMm]="minSide"
          [maxMm]="maxSide"
          (committed)="resized.emit({ axis: 'width', sizeMm: $event })"
        />
        <sc-length-field
          label="Length (south to north)"
          [valueMm]="s.lengthMm"
          [units]="units()"
          [minMm]="minSide"
          [maxMm]="maxSide"
          (committed)="resized.emit({ axis: 'length', sizeMm: $event })"
        />
      }
      <sc-length-field
        label="Ceiling height"
        [valueMm]="r.geometry.ceilingHeightMm"
        [units]="units()"
        [minMm]="minCeiling"
        [maxMm]="maxCeiling()"
        (committed)="ceiling.emit($event)"
      />
      <p class="sc-muted small">
        Drag the room on the plan or in 3D to move it; it snaps against the walls of the rooms next to it, so
        they share the wall.
      </p>
    } @else if (stair(); as st) {
      <h3>Stair up to {{ floorName(st.level + 1) }}</h3>
      <div class="row">
        <button scButton="secondary" size="sm" type="button" (click)="stairTurned.emit()">
          <svg lucideRotateCw aria-hidden="true"></svg> Turn 90°
        </button>
        <button scButton="danger" size="sm" type="button" (click)="removed.emit()">
          <svg lucideTrash2 aria-hidden="true"></svg> Delete stair
        </button>
      </div>
      <sc-form-field label="Type">
        <select scInput [value]="st.type" (change)="stairChanged.emit({ ...st, type: $any(text($event)) })">
          @for (t of stairTypes; track t) {
            <option [value]="t" [selected]="t === st.type">{{ stairNames[t] }}</option>
          }
        </select>
      </sc-form-field>
      <sc-length-field
        label="Width"
        [valueMm]="st.widthMm"
        [units]="units()"
        [minMm]="limits.minStairWidthMm"
        [maxMm]="limits.maxStairWidthMm"
        (committed)="stairChanged.emit({ ...st, widthMm: $event })"
      />
      @if (st.type !== 'straight') {
        <sc-form-field [label]="st.type === 'spiral' ? 'Climbs' : 'Turns'">
          <select scInput [value]="st.turn" (change)="stairChanged.emit({ ...st, turn: $any(text($event)) })">
            @for (t of stairTurns; track t) {
              <option [value]="t" [selected]="t === st.turn">{{ t === 'left' ? 'Left' : 'Right' }}</option>
            }
          </select>
        </sc-form-field>
      }
      <sc-form-field label="Handrails">
        <select
          scInput
          [value]="st.handrails"
          (change)="stairChanged.emit({ ...st, handrails: $any(text($event)) })"
        >
          @for (h of handrails; track h) {
            <option [value]="h" [selected]="h === st.handrails">{{ handrailNames[h] }}</option>
          }
        </select>
      </sc-form-field>
      <sc-form-field label="Colour">
        <input
          scInput
          type="color"
          [value]="st.colour"
          (change)="stairChanged.emit({ ...st, colour: text($event).toUpperCase() })"
        />
      </sc-form-field>
      @if (stairFacts(); as f) {
        <p class="sc-muted small" data-testid="stair-facts">{{ f }}</p>
      }
      <p class="sc-muted small">
        Drag the stair into any room to move it, or turn it with Q and E. It goes to the nearest place that
        fits. If nothing is above it there, a landing is added.
      </p>
    } @else if (roof(); as rf) {
      <h3>Roof over {{ floorName(rf.level) }}</h3>
      <div class="row">
        <button
          scButton="secondary"
          size="sm"
          type="button"
          (click)="roofChanged.emit({ ...rf, rotationDeg: $any((rf.rotationDeg + 90) % 360) })"
        >
          <svg lucideRotateCw aria-hidden="true"></svg> Turn 90°
        </button>
        <button scButton="danger" size="sm" type="button" (click)="removed.emit()">
          <svg lucideTrash2 aria-hidden="true"></svg> Delete roof
        </button>
      </div>
      <sc-form-field label="Type">
        <select scInput [value]="rf.type" (change)="roofChanged.emit({ ...rf, type: $any(text($event)) })">
          @for (t of roofTypes; track t) {
            <option [value]="t" [selected]="t === rf.type">{{ roofNames[t] }}</option>
          }
        </select>
      </sc-form-field>
      <sc-length-field
        label="Width (along the ridge)"
        [valueMm]="rf.widthMm"
        [units]="units()"
        [minMm]="limits.minRoofSideMm"
        [maxMm]="limits.maxRoofSideMm"
        (committed)="roofChanged.emit({ ...rf, widthMm: $event })"
      />
      <sc-length-field
        label="Depth"
        [valueMm]="rf.depthMm"
        [units]="units()"
        [minMm]="limits.minRoofSideMm"
        [maxMm]="limits.maxRoofSideMm"
        (committed)="roofChanged.emit({ ...rf, depthMm: $event })"
      />
      @if (rf.type !== 'flat') {
        <sc-form-field label="Pitch (degrees)">
          <input
            scInput
            type="number"
            min="5"
            [max]="limits.maxRoofPitchDeg"
            step="1"
            [value]="rf.pitchDeg"
            (change)="roofChanged.emit({ ...rf, pitchDeg: +text($event) })"
          />
        </sc-form-field>
      }
      <sc-length-field
        label="Overhang"
        [valueMm]="rf.overhangMm"
        [units]="units()"
        [minMm]="0"
        [maxMm]="limits.maxRoofOverhangMm"
        (committed)="roofChanged.emit({ ...rf, overhangMm: $event })"
      />
    }
  `,
})
export class HouseInspector {
  /** A wall drawn inside a room. */
  readonly insideWall = input<{
    readonly name: string;
    readonly lengthMm: number;
    readonly thicknessMm: number;
  } | null>(null);
  readonly room = input<HouseRoom | null>(null);
  /** The room's doors, windows and removed walls, its neighbours' on shared walls too. */
  readonly openings = input<readonly OpeningRow[]>([]);
  readonly stair = input<HouseStair | null>(null);
  readonly roof = input<HouseRoof | null>(null);
  readonly floors = input<readonly HouseFloor[]>([]);
  readonly units = input<LengthUnits>('metric');

  readonly wallLength = output<number>();
  readonly wallThickness = output<number>();
  readonly renamed = output<string>();
  readonly movedToFloor = output<number>();
  readonly resized = output<{ axis: 'width' | 'length'; sizeMm: number }>();
  readonly ceiling = output<number>();
  readonly turned = output<void>();
  readonly removed = output<void>();
  readonly openingPicked = output<string>();
  readonly openingRemoved = output<string>();
  readonly stairChanged = output<HouseStair>();
  /** Turn it a quarter: the editor finds where it fits. */
  readonly stairTurned = output<void>();
  readonly roofChanged = output<HouseRoof>();

  protected readonly limits = HOUSE_LIMITS;
  protected readonly wallLimits = GEOMETRY_LIMITS;
  protected readonly minSide = 500;
  protected readonly maxSide = 30_000;
  protected readonly minCeiling = GEOMETRY_LIMITS.minCeilingHeightMm;
  protected readonly stairTypes = STAIR_TYPES;
  protected readonly stairNames = STAIR_NAMES;
  protected readonly stairTurns = STAIR_TURNS;
  protected readonly handrails = HANDRAILS;
  protected readonly handrailNames = HANDRAIL_NAMES;
  protected readonly roofTypes = ROOF_TYPES;
  protected readonly roofNames = ROOF_NAMES;

  protected readonly size = computed(() => {
    const r = this.room();
    return r ? roomSize(r.geometry) : null;
  });

  /** A ceiling can reach its floor's height less the slab above. */
  protected readonly maxCeiling = computed(() => {
    const r = this.room();
    const floor = this.floors().find((f) => f.level === r?.floorLevel);
    return floor ? floor.heightMm - HOUSE_LIMITS.slabMm : GEOMETRY_LIMITS.maxCeilingHeightMm;
  });

  /** "15 steps of 187 mm, 3.4 m long" for the selected stair. */
  protected readonly stairFacts = computed(() => {
    const st = this.stair();
    const floor = this.floors().find((f) => f.level === st?.level);
    if (!st || !floor) return null;
    const plan = stairPlan(st, floor.heightMm);
    return `${plan.rule.risers} steps of ${Math.round(plan.rule.riserMm)} mm, ${formatLength(plan.widthMm, this.units())} by ${formatLength(plan.depthMm, this.units())}.`;
  });

  protected floorName(level: number): string {
    return this.floors().find((f) => f.level === level)?.name ?? 'the floor above';
  }

  protected text(event: Event): string {
    return (event.target as HTMLInputElement | HTMLSelectElement).value;
  }
}
