import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { LucideScissors, LucideTrash2, LucideUndo2 } from '@lucide/angular';
import {
  styleOptions,
  GEOMETRY_LIMITS,
  addOpening,
  area,
  defaultStyle,
  formatArea,
  formatLength,
  isOpenWall,
  openWallOf,
  removeCorner,
  openingName,
  removeOpening,
  roomSize,
  setCeilingHeight,
  setWallLength,
  setWallThickness,
  splitWall,
  trySetRoomSize,
  updateOpening,
  wallFrame,
  type LengthUnits,
  type OpeningType,
} from '@spacecraft/planner/engine';

import type { RoomGeometry, WallTextureResponse } from '@spacecraft/shared/models';
import { Button, FormField, Input } from '@spacecraft/shared/ui';
import type { GeometryEdit } from './geometry-editor';
import { LengthField } from './length-field';
import { OpeningGallery, type OpeningChoice } from './opening-gallery';
import type { PlanSelection } from './room-plan.store';

const L = GEOMETRY_LIMITS;

/**
 * Properties of the selection, edited with typed values: the room (ceiling height, wall thickness, area), a wall
 * (length, thickness, add an opening, split), a corner, or an opening (size, position, door hinge and swing).
 * Everything the pointer can do on the plan can be done here with the keyboard.
 */
@Component({
  selector: 'sc-plan-inspector',
  imports: [Button, FormField, Input, LengthField, LucideScissors, LucideTrash2, LucideUndo2, OpeningGallery],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './plan-inspector.scss',
  template: `
    @switch (view().kind) {
      @case ('wall') {
        @if (wall(); as w) {
          <h3>{{ wallLabel() }}</h3>
          <button scButton="danger" size="sm" type="button" (click)="wallRemoved.emit(w.id)">
            <svg lucideTrash2 aria-hidden="true"></svg> Remove wall
          </button>
          <p class="sc-muted small">
            Opens the room on this side. The floor keeps its shape, and you can put the wall back.
          </p>
          <sc-length-field
            label="Length"
            [valueMm]="w.lengthMm"
            [units]="units()"
            [minMm]="minWall"
            [maxMm]="maxCoordinate"
            (committed)="emit(setWallLength(geometry(), w.id, $event))"
          />
          <sc-length-field
            label="Thickness"
            [valueMm]="w.thicknessMm"
            [units]="units()"
            [minMm]="minThickness"
            [maxMm]="maxThickness"
            (committed)="emit(setWallThickness(geometry(), w.id, $event))"
          />
          @if (texture(); as t) {
            <p class="sc-muted small">This wall has a photo texture.</p>
          }
          <p class="sc-muted small">
            Drag the wall, or focus it and use the arrow keys, to move it in or out.
          </p>
          <h4>Add to this wall</h4>
          <sc-opening-gallery (chosen)="add(w.id, $event)" />
          <button scButton="ghost" size="sm" type="button" (click)="split(w.id)">
            <svg lucideScissors aria-hidden="true"></svg> Split wall (add a corner)
          </button>
          @if (message(); as m) {
            <p class="sc-muted small" role="status">{{ m }}</p>
          }
        }
      }
      @case ('corner') {
        @if (corner(); as c) {
          <h3>{{ cornerLabel() }}</h3>
          <p class="sc-muted">
            {{ format(c.x) }} east, {{ format(c.y) }} north. Drag it on the plan, or focus it and use the
            arrow keys.
          </p>
          <button
            scButton="danger"
            size="sm"
            type="button"
            [disabled]="geometry().corners.length <= minCorners"
            (click)="removeCorner(c.id)"
          >
            <svg lucideTrash2 aria-hidden="true"></svg> Remove corner
          </button>
          @if (geometry().corners.length <= minCorners) {
            <p class="sc-muted small">A room needs at least three corners.</p>
          }
        }
      }
      @case ('opening') {
        @if (removedWall(); as o) {
          <h3>Removed {{ wallLabels().get(o.wallId) ?? 'wall' }}</h3>
          <button scButton size="sm" type="button" (click)="removeOpening(o.id)">
            <svg lucideUndo2 aria-hidden="true"></svg> Put the wall back
          </button>
          <p class="sc-muted small">
            There is no wall here, so the room is open on this side. The dashed line on the plan is where the
            floor ends.
          </p>
        } @else if (opening(); as o) {
          <h3>{{ openingName() }}</h3>
          <!-- First, not under the sizes, where it was easy to miss. -->
          <button scButton="danger" size="sm" type="button" (click)="removeOpening(o.id)">
            <svg lucideTrash2 aria-hidden="true"></svg> Remove {{ o.type === 'passage' ? 'opening' : o.type }}
          </button>
          <sc-form-field label="Style">
            <select
              scInput
              [value]="o.style ?? defaultStyle(o.type) ?? ''"
              (change)="patch(o.id, { style: value($event) || null })"
            >
              <!-- [selected] too: the select's value is set before these options exist, which would pick the first. -->
              @for (s of styles(o.type); track s.value) {
                <option [value]="s.value" [selected]="s.value === (o.style ?? defaultStyle(o.type) ?? '')">
                  {{ s.label }}
                </option>
              }
            </select>
          </sc-form-field>
          <sc-length-field
            label="Width"
            [valueMm]="o.widthMm"
            [units]="units()"
            [minMm]="minOpening"
            [maxMm]="openingMaxWidth()"
            (committed)="patch(o.id, { widthMm: $event })"
          />
          <sc-length-field
            label="Height"
            [valueMm]="o.heightMm"
            [units]="units()"
            [minMm]="minOpening"
            [maxMm]="geometry().ceilingHeightMm - o.sillMm"
            (committed)="patch(o.id, { heightMm: $event })"
          />
          @if (o.type === 'window') {
            <sc-length-field
              label="Height above the floor (sill)"
              [valueMm]="o.sillMm"
              [units]="units()"
              [minMm]="0"
              [maxMm]="geometry().ceilingHeightMm - o.heightMm"
              (committed)="patch(o.id, { sillMm: $event })"
            />
          }
          <sc-length-field
            label="Distance from the wall's start"
            [valueMm]="o.offsetMm"
            [units]="units()"
            [minMm]="0"
            [maxMm]="openingMaxOffset()"
            (committed)="patch(o.id, { offsetMm: $event })"
          />
          @if (o.type === 'door' && o.door; as door) {
            @if (o.style !== 'double') {
              <sc-form-field [label]="o.style === 'sliding' ? 'Slides open towards' : 'Hinge side'">
                <select
                  scInput
                  [value]="door.hinge"
                  (change)="patch(o.id, { door: { hinge: value($event), swing: door.swing } })"
                >
                  <option value="left">Left</option>
                  <option value="right">Right</option>
                </select>
              </sc-form-field>
            }
            <sc-form-field [label]="o.style === 'sliding' ? 'Slides on' : 'Opens'">
              <select
                scInput
                [value]="door.swing"
                (change)="patch(o.id, { door: { hinge: door.hinge, swing: value($event) } })"
              >
                <option value="in">{{ o.style === 'sliding' ? 'The room side' : 'Into the room' }}</option>
                <option value="out">{{ o.style === 'sliding' ? 'The outside' : 'Out of the room' }}</option>
              </select>
            </sc-form-field>
          }
          @if (message(); as m) {
            <p class="sc-muted small" role="status">{{ m }}</p>
          }
        }
      }
      @default {
        <h3>Room</h3>
        <dl class="facts">
          <div>
            <dt>Floor area</dt>
            <dd>{{ areaText() }}</dd>
          </div>
          <div>
            <dt>Walls</dt>
            <dd>{{ geometry().walls.length }}</dd>
          </div>
        </dl>
        <sc-length-field
          label="Width, west to east"
          [valueMm]="size().widthMm"
          [units]="units()"
          [minMm]="minWall"
          [maxMm]="maxCoordinate"
          (committed)="resize('width', $event)"
        />
        <sc-length-field
          label="Length, south to north"
          [valueMm]="size().lengthMm"
          [units]="units()"
          [minMm]="minWall"
          [maxMm]="maxCoordinate"
          (committed)="resize('length', $event)"
        />
        <p class="sc-muted small">
          The east or north walls move; the room keeps its shape and furniture keeps its size.
        </p>
        <sc-length-field
          label="Ceiling height"
          [valueMm]="geometry().ceilingHeightMm"
          [units]="units()"
          [minMm]="minCeiling"
          [maxMm]="maxCeiling"
          (committed)="emit(setCeilingHeight(geometry(), $event))"
        />
        <sc-length-field
          label="Thickness of every wall"
          [valueMm]="geometry().walls[0]?.thicknessMm ?? defaultThickness"
          [units]="units()"
          [minMm]="minThickness"
          [maxMm]="maxThickness"
          (committed)="emit(setWallThickness(geometry(), null, $event))"
        />
        <p class="sc-muted small">Select a wall, corner, door or window on the plan to change it.</p>
      }
    }
  `,
})
export class PlanInspector {
  readonly geometry = input.required<RoomGeometry>();
  readonly selection = input<PlanSelection>(null);
  readonly units = input<LengthUnits>('metric');
  readonly wallLabels = input<ReadonlyMap<string, string>>(new Map());
  readonly textures = input<ReadonlyMap<string, WallTextureResponse>>(new Map());
  /** Feedback from the last action (e.g. "There is no room for a door on this wall."). */
  readonly message = input<string | null>(null);

  readonly edited = output<GeometryEdit>();
  readonly selected = output<PlanSelection>();
  readonly said = output<string | null>();
  /** Remove wall was pressed: the editor opens it (in a house the room next to it changes too). */
  readonly wallRemoved = output<string>();

  protected readonly setWallLength = setWallLength;
  protected readonly setWallThickness = setWallThickness;
  protected readonly setCeilingHeight = setCeilingHeight;
  protected readonly minWall = L.minWallLengthMm;
  protected readonly maxCoordinate = L.maxCoordinateMm;
  protected readonly minThickness = L.minWallThicknessMm;
  protected readonly maxThickness = L.maxWallThicknessMm;
  protected readonly defaultThickness = L.wallThicknessMm;
  protected readonly minCeiling = L.minCeilingHeightMm;
  protected readonly maxCeiling = L.maxCeilingHeightMm;
  protected readonly minOpening = L.minOpeningSizeMm;
  protected readonly minCorners = L.minCorners;

  /** The selection; a wall that was removed shows as the opening it left. */
  private readonly shown = computed((): PlanSelection => {
    const s = this.selection();
    const open = s?.kind === 'wall' ? openWallOf(this.geometry(), s.id) : null;
    return open ? { kind: 'opening', id: open.id } : s;
  });

  /** Falls back to the room view when the selection no longer exists (after undo, say). */
  protected readonly view = computed((): { kind: 'room' | 'wall' | 'corner' | 'opening' } => {
    const s = this.shown();
    const g = this.geometry();
    if (s?.kind === 'wall' && g.walls.some((w) => w.id === s.id)) return { kind: 'wall' };
    if (s?.kind === 'corner' && g.corners.some((c) => c.id === s.id)) return { kind: 'corner' };
    if (s?.kind === 'opening' && g.openings.some((o) => o.id === s.id)) return { kind: 'opening' };
    return { kind: 'room' };
  });

  protected readonly wall = computed(() => {
    const s = this.selection();
    if (s?.kind !== 'wall') return null;
    const frame = wallFrame(this.geometry(), s.id);
    return frame
      ? { id: s.id, lengthMm: Math.round(frame.length), thicknessMm: frame.wall.thicknessMm }
      : null;
  });

  protected readonly wallLabel = computed(() => this.wallLabels().get(this.wall()?.id ?? '') ?? 'Wall');

  protected readonly texture = computed(() => this.textures().get(this.wall()?.id ?? '') ?? null);

  protected readonly corner = computed(() => {
    const s = this.selection();
    return s?.kind === 'corner' ? (this.geometry().corners.find((c) => c.id === s.id) ?? null) : null;
  });

  protected readonly cornerLabel = computed(() => {
    const id = this.corner()?.id;
    return `Corner ${this.geometry().corners.findIndex((c) => c.id === id) + 1}`;
  });

  protected readonly removedWall = computed(() => {
    const o = this.opening();
    return o && isOpenWall(this.geometry(), o) ? o : null;
  });

  protected readonly opening = computed(() => {
    const s = this.shown();
    return s?.kind === 'opening' ? (this.geometry().openings.find((o) => o.id === s.id) ?? null) : null;
  });

  protected readonly openingName = computed(() => {
    const o = this.opening();
    if (!o) return '';
    return `${openingName(o)} in ${this.wallLabels().get(o.wallId) ?? 'wall'}`;
  });

  protected readonly size = computed(() => roomSize(this.geometry()));
  protected readonly defaultStyle = defaultStyle;

  protected readonly styles = styleOptions;

  protected resize(axis: 'width' | 'length', sizeMm: number): void {
    const next = trySetRoomSize(this.geometry(), axis, sizeMm);
    if (!next) {
      this.said.emit(
        `The room cannot be ${this.format(sizeMm)} ${axis === 'width' ? 'wide' : 'long'}: walls would cross.`,
      );
      return;
    }
    this.emit(next);
  }

  private readonly openingWallLength = computed(() => {
    const o = this.opening();
    const frame = o ? wallFrame(this.geometry(), o.wallId) : undefined;
    return frame ? Math.floor(frame.length) : 0;
  });

  protected readonly openingMaxWidth = computed(
    () => this.openingWallLength() - (this.opening()?.offsetMm ?? 0),
  );
  protected readonly openingMaxOffset = computed(
    () => this.openingWallLength() - (this.opening()?.widthMm ?? 0),
  );

  protected readonly areaText = computed(() =>
    formatArea(Math.abs(area(this.geometry().corners)), this.units()),
  );

  protected format(mm: number): string {
    return formatLength(mm, this.units());
  }

  protected emit(geometry: RoomGeometry): void {
    this.said.emit(null);
    this.edited.emit({ geometry, mergeKey: null });
  }

  protected add(wallId: string, choice: OpeningChoice): void {
    const type: OpeningType = choice.type;
    const result = addOpening(this.geometry(), wallId, type, choice.style);
    if (!result) {
      this.said.emit(`There is no room for ${type === 'passage' ? 'an opening' : `a ${type}`} on this wall.`);
      return;
    }
    this.emit(result.geometry);
    this.selected.emit({ kind: 'opening', id: result.openingId });
  }

  protected split(wallId: string): void {
    const result = splitWall(this.geometry(), wallId);
    if (!result) {
      this.said.emit('This wall is too short to split.');
      return;
    }
    this.emit(result.geometry);
    this.selected.emit({ kind: 'corner', id: result.cornerId });
  }

  protected removeCorner(id: string): void {
    const next = removeCorner(this.geometry(), id);
    if (next) {
      this.emit(next);
      this.selected.emit(null);
    }
  }

  protected removeOpening(id: string): void {
    const removed = this.removedWall();
    this.emit(removeOpening(this.geometry(), id));
    this.selected.emit(null);
    if (removed) {
      const name = this.wallLabels().get(removed.wallId) ?? 'wall';
      this.said.emit(`${name.charAt(0).toUpperCase()}${name.slice(1)} is back.`);
    }
  }

  protected patch(id: string, patch: Parameters<typeof updateOpening>[2]): void {
    this.emit(updateOpening(this.geometry(), id, patch));
  }

  protected value(event: Event): never {
    return (event.target as HTMLSelectElement).value as never;
  }
}
