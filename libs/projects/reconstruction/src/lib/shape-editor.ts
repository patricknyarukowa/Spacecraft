import { computed, signal } from '@angular/core';
import {
  type RightAngleShape,
  type ShapeProblem,
  type WallFeature,
  addWallFeature,
  formatLength,
  lShapeWalls,
  rectangleWalls,
  rightAngleGeometry,
  rightAngleShapeOf,
  setRightAngleWallLength,
  shapeProblems,
  workedOutWalls,
} from '@spacecraft/planner/engine';
import type { RightAngleWallRequest, RoomGeometry } from '@spacecraft/shared/models';

/** Walls shorter than this show in their neighbours' photos, so guided capture skips them (server `MinPhotographedWallMm`). */
export const MIN_PHOTOGRAPHED_WALL_MM = 600;

export type ShapePreset = 'rectangle' | 'l-shape';

export interface WallRow {
  readonly index: number;
  /** "Wall 3", as numbered on the plan. */
  readonly name: string;
  readonly lengthMm: number;
  /** Worked out from the others so the walls meet; shown, not typed. */
  readonly workedOut: boolean;
  /** Too short to need a photo of its own. */
  readonly short: boolean;
}

/**
 * The room-shape step of rooms from photos (ADR-120), shared by web and Android: start from a rectangle or an L,
 * type each wall's length, add recesses and box-outs, undo. Corners are right angles; two walls are worked out so the
 * shape always closes, and problems are explained in plain words.
 */
export class ShapeEditor {
  readonly preset = signal<ShapePreset>('rectangle');
  readonly walls = signal<RightAngleShape>(rectangleWalls(4000, 3000));
  private readonly history = signal<readonly RightAngleShape[]>([]);
  /** True once a recess or box-out was added (the preset no longer describes the shape). */
  readonly customised = signal(false);

  readonly canUndo = computed(() => this.history().length > 0);
  readonly problems = computed<ShapeProblem[]>(() => shapeProblems(this.walls()));
  readonly valid = computed(() => this.problems().length === 0);
  readonly rows = computed<WallRow[]>(() => {
    const worked = workedOutWalls(this.walls());
    return this.walls().map((wall, index) => ({
      index,
      name: `Wall ${index + 1}`,
      lengthMm: wall.lengthMm,
      workedOut: worked.includes(index),
      short: wall.lengthMm < MIN_PHOTOGRAPHED_WALL_MM,
    }));
  });

  /** The plan for the preview and the wall lists (empty openings; the photos find doors and windows). */
  geometry(ceilingHeightMm: number): RoomGeometry {
    return rightAngleGeometry(this.walls(), ceilingHeightMm);
  }

  /** What the server is sent (`shape.kind = 'walls'`). */
  request(): RightAngleWallRequest[] {
    return this.walls().map((w) => ({ heading: w.heading, lengthMm: w.lengthMm }));
  }

  startRectangle(lengthMm: number, widthMm: number): void {
    this.replace(rectangleWalls(lengthMm, widthMm), 'rectangle');
  }

  /** An L the size of the room, missing a corner a third of each side, to adjust. */
  startLShape(lengthMm = 5000, widthMm = 4000): void {
    const cut = (mm: number) => Math.max(1000, Math.round(mm / 3 / 10) * 10);
    this.replace(lShapeWalls(lengthMm, widthMm, cut(lengthMm), cut(widthMm)), 'l-shape');
  }

  /** Starts from an existing plan when its corners are all right angles; returns false otherwise. */
  startFrom(geometry: RoomGeometry): boolean {
    const shape = rightAngleShapeOf(geometry);
    if (!shape) return false;
    this.replace(shape, shape.length === 4 ? 'rectangle' : shape.length === 6 ? 'l-shape' : 'rectangle');
    this.customised.set(shape.length > 6);
    return true;
  }

  setLength(index: number, lengthMm: number): void {
    const next = setRightAngleWallLength(this.walls(), index, lengthMm);
    if (next !== this.walls()) this.commit(next);
  }

  /** Adds a recess or box-out; returns the problem in words when it doesn't fit, or null. */
  addFeature(index: number, feature: WallFeature): string | null {
    const result = addWallFeature(this.walls(), index, feature);
    if (!Array.isArray(result)) return (result as ShapeProblem).message;
    this.commit(result as RightAngleShape);
    this.customised.set(true);
    return null;
  }

  undo(): void {
    const past = this.history();
    if (past.length === 0) return;
    this.walls.set(past[past.length - 1]);
    this.history.set(past.slice(0, -1));
  }

  /** "Walls 1 and 3 are worked out…": the note under the list. */
  workedOutNote(): string {
    const [a, b] = workedOutWalls(this.walls());
    return `Walls ${a + 1} and ${b + 1} are worked out from the others, so the walls always meet.`;
  }

  length(mm: number): string {
    return formatLength(mm, 'metric');
  }

  private replace(shape: RightAngleShape, preset: ShapePreset): void {
    this.commit(shape);
    this.preset.set(preset);
    this.customised.set(false);
  }

  private commit(next: RightAngleShape): void {
    this.history.set([...this.history(), this.walls()].slice(-50));
    this.walls.set(next);
  }
}
