import { Injectable, computed, inject, signal } from '@angular/core';
import {
  GEOMETRY_LIMITS,
  type OpeningType,
  type PlanFrame,
  type PlanRotation,
  type Point,
  TRACE_LIMITS,
  type TraceDraft,
  type TraceOpening,
  type TraceRoom,
  draftProblems,
  emptyDraft,
  outlineProblems,
  outlineToRoom,
  outlineWallLengths,
  pixelToPlan,
  planToPixel,
  scaleFromLine,
  setOutlineWallLength,
} from '@spacecraft/planner/engine';
import { ProjectsApi } from '@spacecraft/projects/state';
import { ApiError } from '@spacecraft/shared/data-access';
import type { FloorPlanResponse, RoomResponse } from '@spacecraft/shared/models';

/** How long after the last change the draft is saved. */
export const TRACE_AUTOSAVE_MS = 1000;

/** The scale line's ends in image pixels and the length it shows. */
export interface ScaleLine {
  readonly a: Point;
  readonly b: Point;
  readonly lengthMm: number;
}

export type SaveState = 'saved' | 'saving' | 'unsaved' | 'error' | 'conflict';

/** What a click on the plan does: move the scale line's ends, trace a room, add a door or window, or select. */
export type TraceMode = 'scale' | 'trace' | 'opening' | 'select';

/** A traced room as the page shows it: its outline in plan millimetres, sizes and any problems. */
export interface TracedRoomView {
  readonly room: TraceRoom;
  readonly planPoints: readonly Point[];
  readonly wallLengths: readonly number[];
  readonly problems: readonly string[];
  /** The bounding box in millimetres, for "3.62 × 4.10 m". */
  readonly widthMm: number;
  readonly depthMm: number;
}

const DEFAULT_OPENING_MM: Readonly<Record<OpeningType, number>> = { door: 820, window: 1200, passage: 900 };

/**
 * Tracing one floor plan (PLAN 19.3, 19.4; ADR-138, ADR-139). Outlines stay in the image's pixels, so the scale and
 * the turn can change until the rooms are created; sizes, snapping and the rooms themselves are worked out in plan
 * millimetres. Every change is saved as a draft a second later, with the plan's version, so a reload or another
 * device keeps the work and two tabs can't overwrite each other.
 */
@Injectable()
export class PlanTraceStore {
  private readonly api = inject(ProjectsApi);
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private saving: Promise<void> | null = null;

  readonly plan = signal<FloorPlanResponse | null>(null);
  readonly draft = signal<TraceDraft>(emptyDraft());
  readonly scale = signal<ScaleLine | null>(null);
  readonly rotation = signal<PlanRotation>(0);
  readonly floorLevel = signal(0);
  readonly ceilingMm = signal<number>(GEOMETRY_LIMITS.defaultCeilingMm);
  readonly saveState = signal<SaveState>('saved');
  readonly error = signal<string | null>(null);
  readonly loading = signal(false);
  readonly creating = signal(false);

  // ---- What the page is doing (shared by the plan and the side panel)
  readonly mode = signal<TraceMode>('scale');
  readonly selectedRoomId = signal<string | null>(null);
  /** The outline being traced, in image pixels; it becomes a room when it is closed. */
  readonly outline = signal<readonly Point[]>([]);
  readonly openingType = signal<OpeningType>('door');
  /** The scale line's ends in image pixels, there before its length is typed. */
  readonly scaleEnds = signal<{ readonly a: Point; readonly b: Point } | null>(null);

  readonly mmPerPixel = computed(() => {
    const s = this.scale();
    return s ? scaleFromLine(s.a, s.b, s.lengthMm) : null;
  });

  readonly frame = computed<PlanFrame | null>(() => {
    const plan = this.plan();
    const mm = this.mmPerPixel();
    return plan && mm
      ? { widthPx: plan.width, heightPx: plan.height, rotation: this.rotation(), mmPerPixel: mm }
      : null;
  });

  readonly rooms = computed<TracedRoomView[]>(() => {
    const frame = this.frame();
    return this.draft().rooms.map((room) => {
      const planPoints = frame ? room.points.map((p) => pixelToPlan(p, frame)) : [];
      const xs = planPoints.map((p) => p.x);
      const ys = planPoints.map((p) => p.y);
      return {
        room,
        planPoints,
        wallLengths: frame ? outlineWallLengths(planPoints) : [],
        problems: frame ? outlineProblems(planPoints) : [],
        widthMm: xs.length ? Math.max(...xs) - Math.min(...xs) : 0,
        depthMm: ys.length ? Math.max(...ys) - Math.min(...ys) : 0,
      };
    });
  });

  readonly canCreate = computed(
    () =>
      !!this.frame() &&
      this.rooms().length > 0 &&
      this.rooms().every((r) => r.problems.length === 0) &&
      !this.creating(),
  );

  async load(planId: string): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      this.adopt(await this.api.getFloorPlan(planId));
    } catch (e) {
      this.error.set(ApiError.from(e).userMessage);
    } finally {
      this.loading.set(false);
    }
  }

  /** Signed image links expire after a few minutes: fetch fresh ones without touching the work in progress. */
  async refreshUrls(): Promise<void> {
    const plan = this.plan();
    if (!plan) return;
    try {
      const fresh = await this.api.getFloorPlan(plan.id);
      this.plan.update((p) => (p ? { ...p, url: fresh.url, thumbnailUrl: fresh.thumbnailUrl } : p));
    } catch {
      // The old image stays on screen; the next save or reload tries again.
    }
  }

  setScale(line: ScaleLine | null): void {
    this.scale.set(line);
    if (line) this.scaleEnds.set({ a: line.a, b: line.b });
    this.changed();
  }

  /** Moves the scale line's ends; once a length is set, outlines follow the new scale straight away. */
  moveScaleEnds(a: Point, b: Point): void {
    const s = this.scale();
    if (s) {
      this.setScale({ a: round(a), b: round(b), lengthMm: s.lengthMm });
    } else {
      this.scaleEnds.set({ a: round(a), b: round(b) });
    }
  }

  /** The length the scale line shows; false when the line or the length can't be used. */
  setScaleLength(lengthMm: number): boolean {
    const ends = this.scaleEnds();
    if (!ends || scaleFromLine(ends.a, ends.b, lengthMm) === null) return false;
    this.setScale({ ...ends, lengthMm: Math.round(lengthMm) });
    return true;
  }

  /** Starts a new outline (and drops any unfinished one). */
  startTracing(): void {
    this.outline.set([]);
    this.selectedRoomId.set(null);
    this.mode.set('trace');
  }

  addOutlinePoint(p: Point): void {
    if (this.outline().length < TRACE_LIMITS.maxCorners) this.outline.update((o) => [...o, round(p)]);
  }

  removeLastOutlinePoint(): void {
    this.outline.update((o) => o.slice(0, -1));
  }

  cancelOutline(): void {
    this.outline.set([]);
  }

  /** Makes the outline in progress a room, selects it and returns its id. */
  closeOutline(): string | null {
    const id = this.addRoom(this.outline(), `Room ${this.draft().rooms.length + 1}`);
    if (id) {
      this.outline.set([]);
      this.selectedRoomId.set(id);
      this.mode.set('select');
    }
    return id;
  }

  turn(by: 90 | -90): void {
    this.rotation.update((r) => ((r + by + 360) % 360) as PlanRotation);
    this.changed();
  }

  setFloorLevel(level: number): void {
    this.floorLevel.set(level);
    this.changed();
  }

  /** Adds a closed outline (image pixels) as a room; returns its id. */
  addRoom(points: readonly Point[], name: string): string | null {
    if (this.draft().rooms.length >= TRACE_LIMITS.maxRooms || points.length < 3) return null;
    const used = new Set(this.draft().rooms.map((r) => r.id));
    let n = 1;
    while (used.has(`r${n}`)) n++;
    const id = `r${n}`;
    this.updateDraft((rooms) => [
      ...rooms,
      { id, name: name.trim().slice(0, TRACE_LIMITS.maxNameLength), points: points.map(round), openings: [] },
    ]);
    return id;
  }

  renameRoom(id: string, name: string): void {
    this.updateRoom(id, (r) => ({ ...r, name: name.slice(0, TRACE_LIMITS.maxNameLength) }));
  }

  deleteRoom(id: string): void {
    if (this.selectedRoomId() === id) this.selectedRoomId.set(null);
    this.updateDraft((rooms) => rooms.filter((r) => r.id !== id));
  }

  /** Sets a wall's length in millimetres, keeping every angle; false when it can't. */
  setWallLength(id: string, wallIndex: number, lengthMm: number): boolean {
    const frame = this.frame();
    const view = this.rooms().find((r) => r.room.id === id);
    if (!frame || !view) return false;
    const moved = setOutlineWallLength(view.planPoints, wallIndex, lengthMm);
    if (!moved) return false;
    const pixels = moved.map((p) => round(planToPixel(p, frame)));
    const plan = this.plan();
    if (plan && !pixels.every((p) => p.x >= 0 && p.y >= 0 && p.x <= plan.width && p.y <= plan.height)) {
      return false;
    }
    this.updateRoom(id, (r) => ({ ...r, points: pixels }));
    return true;
  }

  /** A door, window or opening centred at `at` (0..1 along the wall) with its usual width. */
  addOpening(id: string, wallIndex: number, type: OpeningType, at: number): void {
    const view = this.rooms().find((r) => r.room.id === id);
    const length = view?.wallLengths[wallIndex];
    if (!view || !length || view.room.openings.length >= TRACE_LIMITS.maxOpeningsPerRoom) return;
    const half = Math.min(0.5, DEFAULT_OPENING_MM[type] / length / 2);
    const centre = Math.min(1 - half, Math.max(half, at));
    this.updateRoom(id, (r) => ({
      ...r,
      openings: [
        ...r.openings,
        { wallIndex, type, from: fraction(centre - half), to: fraction(centre + half) },
      ],
    }));
  }

  updateOpening(id: string, index: number, change: Partial<TraceOpening>): void {
    this.updateRoom(id, (r) => ({
      ...r,
      openings: r.openings.map((o, i) => {
        if (i !== index) return o;
        const next = { ...o, ...change };
        const from = fraction(Math.min(next.from, next.to));
        const to = fraction(Math.max(next.from, next.to));
        return { ...next, from, to: to - from < 0.01 ? Math.min(1, from + 0.01) : to };
      }),
    }));
  }

  deleteOpening(id: string, index: number): void {
    this.updateRoom(id, (r) => ({ ...r, openings: r.openings.filter((_, i) => i !== index) }));
  }

  /** Saves now if anything is waiting; resolves when it is done. */
  async flush(): Promise<void> {
    clearTimeout(this.saveTimer);
    if (this.saveState() === 'unsaved') {
      await this.save();
    } else if (this.saving) {
      await this.saving;
    }
  }

  /**
   * Creates every traced room at once, or none (ADR-139), then clears them from the draft. Returns the new rooms,
   * or null when it failed (the reason is in `error`).
   */
  async createRooms(): Promise<RoomResponse[] | null> {
    const plan = this.plan();
    const frame = this.frame();
    if (!plan || !frame || !this.canCreate()) return null;
    this.creating.set(true);
    this.error.set(null);
    try {
      const rooms = this.rooms().map((view) => {
        const made = outlineToRoom(view.planPoints, view.room.openings, this.ceilingMm());
        if (made.problems.length > 0) {
          throw new Error(`${view.room.name}: ${made.problems[0]}`);
        }
        return {
          name: view.room.name.trim(),
          geometry: made.geometry,
          planXMm: made.planXMm,
          planYMm: made.planYMm,
        };
      });
      await this.flush();
      const created = await this.api.createRoomsBatch(plan.projectId, {
        floorPlanId: plan.id,
        floorLevel: this.floorLevel(),
        rooms,
      });
      this.draft.set(emptyDraft());
      this.changed();
      await this.flush();
      return created;
    } catch (e) {
      this.error.set(
        e instanceof ApiError
          ? (Object.values(e.fieldErrors)[0]?.[0] ?? e.userMessage)
          : e instanceof Error
            ? e.message
            : 'The rooms could not be created.',
      );
      return null;
    } finally {
      this.creating.set(false);
    }
  }

  dispose(): void {
    clearTimeout(this.saveTimer);
  }

  private adopt(plan: FloorPlanResponse): void {
    this.plan.set(plan);
    // A first line across the middle of the plan, for the person to drag onto a length they know.
    this.scaleEnds.set(
      plan.scale
        ? { a: { x: plan.scale.ax, y: plan.scale.ay }, b: { x: plan.scale.bx, y: plan.scale.by } }
        : {
            a: { x: Math.round(plan.width * 0.3), y: Math.round(plan.height / 2) },
            b: { x: Math.round(plan.width * 0.7), y: Math.round(plan.height / 2) },
          },
    );
    this.mode.set(plan.scale ? 'select' : 'scale');
    this.rotation.set((plan.rotation as PlanRotation) ?? 0);
    this.floorLevel.set(plan.floorLevel);
    this.scale.set(
      plan.scale
        ? {
            a: { x: plan.scale.ax, y: plan.scale.ay },
            b: { x: plan.scale.bx, y: plan.scale.by },
            lengthMm: plan.scale.lengthMm,
          }
        : null,
    );
    this.draft.set({
      schemaVersion: plan.draft.schemaVersion,
      rooms: plan.draft.rooms.map((r) => ({
        id: r.id,
        name: r.name,
        points: r.points.map((p) => ({ x: p.x, y: p.y })),
        openings: r.openings.map((o) => ({
          wallIndex: o.wallIndex,
          type: o.type as OpeningType,
          from: o.from,
          to: o.to,
        })),
      })),
    });
    this.saveState.set('saved');
  }

  private updateRoom(id: string, change: (room: TraceRoom) => TraceRoom): void {
    this.updateDraft((rooms) => rooms.map((r) => (r.id === id ? change(r) : r)));
  }

  private updateDraft(change: (rooms: readonly TraceRoom[]) => readonly TraceRoom[]): void {
    this.draft.update((d) => ({ ...d, rooms: change(d.rooms) }));
    this.changed();
  }

  private changed(): void {
    if (this.saveState() === 'conflict') return;
    this.saveState.set('unsaved');
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.save(), TRACE_AUTOSAVE_MS);
  }

  private async save(): Promise<void> {
    if (this.saving) {
      await this.saving;
      if (this.saveState() !== 'unsaved') return;
    }
    const plan = this.plan();
    if (!plan) return;
    const problems = draftProblems(this.draft(), { widthPx: plan.width, heightPx: plan.height });
    if (problems.length > 0) {
      this.saveState.set('error');
      this.error.set(problems[0]);
      return;
    }
    const s = this.scale();
    const valid = s && scaleFromLine(s.a, s.b, s.lengthMm) !== null;
    this.saveState.set('saving');
    this.saving = (async () => {
      try {
        const saved = await this.api.updateFloorPlan(
          plan.id,
          {
            scale: valid
              ? { ax: s.a.x, ay: s.a.y, bx: s.b.x, by: s.b.y, lengthMm: Math.round(s.lengthMm) }
              : null,
            rotation: this.rotation(),
            floorLevel: this.floorLevel(),
            draft: {
              schemaVersion: this.draft().schemaVersion,
              rooms: this.draft().rooms.map((r) => ({
                id: r.id,
                name: r.name,
                points: r.points.map((p) => ({ x: p.x, y: p.y })),
                openings: r.openings.map((o) => ({ ...o })),
              })),
            },
          },
          plan.version,
        );
        // The draft signal keeps anything changed while the request was out; take the new version and fresh links.
        this.plan.set(saved);
        if (this.saveState() === 'saving') this.saveState.set('saved');
        this.error.set(null);
      } catch (e) {
        const error = ApiError.from(e);
        if (error.status === 412) {
          this.saveState.set('conflict');
          this.error.set('This plan was changed in another tab or device. Reload to see the latest version.');
        } else {
          this.saveState.set('error');
          this.error.set(Object.values(error.fieldErrors)[0]?.[0] ?? error.userMessage);
        }
      } finally {
        this.saving = null;
      }
    })();
    await this.saving;
  }
}

function round(p: Point): Point {
  return { x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 };
}

function fraction(v: number): number {
  return Math.round(Math.min(1, Math.max(0, v)) * 10_000) / 10_000;
}
