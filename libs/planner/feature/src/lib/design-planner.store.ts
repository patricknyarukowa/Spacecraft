import { computed, inject } from '@angular/core';
import { patchState, signalStore, withComputed, withHooks, withMethods, withState } from '@ngrx/signals';
import {
  addItem,
  boundsOf as extentOf,
  type CatalogueBounds,
  createHistory,
  addMeasure,
  duplicateGroups,
  duplicateItem,
  findItem,
  followRoomChange,
  freeSpot,
  type History,
  layoutWarnings,
  type LengthUnits,
  type LightingMode,
  moveInside,
  moveItem,
  removeMeasure,
  normaliseDegrees,
  type Point,
  pushRecentColour,
  record,
  redo,
  removeItem,
  resetItemSize,
  resizeItem,
  roomCentre,
  roomPolygon,
  rotateItem,
  seal,
  setCeilingColour,
  setElevation,
  setFloor,
  setLighting,
  replaceItem,
  setLabel,
  setLocked,
  setVariant,
  setWallFinish,
  snapDegrees,
  snapToWalls,
  WALL_DRAG_SNAP_MM,
  WALL_SNAP_DISTANCE_MM,
  tryMoveWall,
  trySetRoomSize,
  undo,
  updateMeasure,
  validateGeometry,
  validateScene,
  warnedItemIds,
} from '@spacecraft/planner/engine';
import { ProjectsApi } from '@spacecraft/projects/state';
import { DESIGN_MARK, markOnce } from './design-view-3d';
import { ApiError } from '@spacecraft/shared/data-access';
import type {
  CatalogueItemResponse,
  DesignResponse,
  RoomGeometry,
  RoomResponse,
  SceneDimensions,
  SceneDocument,
  WallFinish,
  WallTextureResponse,
} from '@spacecraft/shared/models';

/** Wait this long after the last edit before saving automatically. */
export const AUTOSAVE_DELAY_MS = 1500;
const RECENT_COLOURS_DELAY_MS = 1000;
const EMPTY: readonly string[] = [];

/**
 * What one undo step holds: the design's furniture and finishes, and the room's shape. A room change and the
 * furniture it moves undo together (ADR-121).
 */
export interface PlannerDocument {
  readonly scene: SceneDocument;
  readonly geometry: RoomGeometry;
}

interface DesignPlannerState {
  readonly design: DesignResponse | null;
  readonly room: RoomResponse | null;
  readonly projectName: string | null;
  readonly recentColours: readonly string[];
  /** Active catalogue items the user can add. */
  readonly catalogue: readonly CatalogueItemResponse[];
  /** Items the design already places, retired ones included (from the design response). */
  readonly placed: readonly CatalogueItemResponse[];
  readonly textures: readonly WallTextureResponse[];
  readonly history: History<PlannerDocument> | null;
  /** The scene as last loaded or saved (JSON), to tell whether there are unsaved changes. */
  readonly savedJson: string | null;
  /** The room's shape as last loaded or saved (JSON): a change is saved with the scene (ADR-121). */
  readonly savedGeometryJson: string | null;
  /** What the last room change did to the furniture, or the shared-shape notice; cleared on the next edit. */
  readonly notice: string | null;
  /** The shared-shape notice has been shown in this session (ADR-121). */
  readonly sharedNoticeShown: boolean;
  readonly selectedId: string | null;
  /** An item is being dragged or turned: autosave waits for the gesture to end. */
  readonly gesture: boolean;
  readonly loading: boolean;
  readonly saving: boolean;
  readonly notFound: boolean;
  /** The design was saved on another device since it was loaded (412). */
  readonly conflict: boolean;
  readonly error: string | null;
  readonly lastSavedAt: number | null;
  readonly units: LengthUnits;
}

/**
 * One design while it is being planned (PLAN section 7): the room, the scene with an undo history, the furniture
 * catalogue and the project's recent colours. Edits go through the planner engine, so values stay in range and
 * locked items stay put; the scene is validated locally with the server's rules and saved automatically a moment
 * after the last change, with the version it was loaded at (If-Match). A save from another device is a conflict the
 * user resolves, never a silent overwrite.
 */
export const DesignPlannerStore = signalStore(
  withState<DesignPlannerState>({
    design: null,
    room: null,
    projectName: null,
    recentColours: [],
    catalogue: [],
    placed: [],
    textures: [],
    history: null,
    savedJson: null,
    savedGeometryJson: null,
    notice: null,
    sharedNoticeShown: false,
    selectedId: null,
    gesture: false,
    loading: false,
    saving: false,
    notFound: false,
    conflict: false,
    error: null,
    lastSavedAt: null,
    units: 'metric',
  }),
  withComputed((store) => {
    const scene = computed(() => store.history()?.present.scene ?? null);
    const geometry = computed(() => store.history()?.present.geometry ?? store.room()?.geometry ?? null);
    const catalogueById = computed(() => {
      const map = new Map<string, CatalogueItemResponse>();
      for (const item of store.placed()) map.set(item.id, item);
      for (const item of store.catalogue()) map.set(item.id, item);
      return map;
    });
    const boundsOf = computed(() => {
      const map = catalogueById();
      return (id: string): CatalogueBounds | undefined => {
        const item = map.get(id);
        return item
          ? {
              widthMm: item.widthMm,
              depthMm: item.depthMm,
              heightMm: item.heightMm,
              minScale: item.minScale,
              maxScale: item.maxScale,
              variants: item.variants.map((v) => v.name),
            }
          : undefined;
      };
    });
    const warnings = computed(() => {
      const s = scene();
      const g = geometry();
      return s && g ? layoutWarnings(s, g) : [];
    });
    const roomDirty = computed(() => {
      const g = geometry();
      return !!g && store.savedGeometryJson() !== null && JSON.stringify(g) !== store.savedGeometryJson();
    });
    return {
      scene,
      /** The room's shape as edited in this planner (saved with the design, ADR-121). */
      geometry,
      roomDirty,
      catalogueById,
      boundsOf,
      warnings,
      warnedIds: computed(() => warnedItemIds(warnings())),
      problems: computed(() => {
        const s = scene();
        const g = geometry();
        const roomProblems = g && roomDirty() ? validateGeometry(g) : EMPTY;
        return s ? [...roomProblems, ...validateScene(s, boundsOf())] : roomProblems;
      }),
      dirty: computed(() => {
        const s = scene();
        return (!!s && store.savedJson() !== null && JSON.stringify(s) !== store.savedJson()) || roomDirty();
      }),
      /** Items that stand outside the walls (after a room change, say): Move inside puts them back. */
      outsideIds: computed(
        () =>
          new Set(
            warnings()
              .filter((w) => w.kind === 'outside')
              .map((w) => w.itemId),
          ),
      ),
      /** Same model placed more than once in nearly one spot (ADR-125): Tidy duplicates removes the extras. */
      duplicates: computed(() => {
        const s = scene();
        return s ? duplicateGroups(s) : [];
      }),
      canUndo: computed(() => (store.history()?.past.length ?? 0) > 0),
      canRedo: computed(() => (store.history()?.future.length ?? 0) > 0),
      selectedItem: computed(() => {
        const s = scene();
        const id = store.selectedId();
        return s && id ? (findItem(s, id) ?? null) : null;
      }),
      /** "Wall 1".. in plan order, as on the photos and floor-plan pages. */
      wallLabels: computed(
        () => new Map((geometry()?.walls ?? []).map((w, i) => [w.id, `Wall ${i + 1}`] as const)),
      ),
      textureByWall: computed(() => new Map(store.textures().map((t) => [t.wallId, t] as const))),
    };
  }),
  withMethods((store, api = inject(ProjectsApi)) => {
    let autosaveTimer: ReturnType<typeof setTimeout> | undefined;
    let coloursTimer: ReturnType<typeof setTimeout> | undefined;
    let pendingSave: Promise<boolean> | null = null;

    const message = (error: unknown, fallback: string): string =>
      error instanceof ApiError ? (Object.values(error.fieldErrors)[0]?.[0] ?? error.userMessage) : fallback;

    const adopt = (design: DesignResponse, room: RoomResponse): void => {
      patchState(store, {
        design,
        room,
        placed: design.catalogue,
        savedJson: JSON.stringify(design.scene),
        savedGeometryJson: JSON.stringify(room.geometry),
        history: createHistory({ scene: design.scene, geometry: room.geometry }),
        conflict: false,
        notice: null,
      });
    };

    const doSave = async (version: string): Promise<boolean> => {
      const design = store.design();
      const scene = store.scene();
      const room = store.room();
      const geometry = store.geometry();
      if (!design || !scene || !room || !geometry) return false;
      if (store.problems().length > 0) {
        patchState(store, { error: store.problems()[0] });
        return false;
      }
      const json = JSON.stringify(scene);
      const geometryJson = JSON.stringify(geometry);
      patchState(store, { saving: true, error: null });
      try {
        // A changed room is saved with the scene in one transaction, both versions checked (ADR-121).
        if (store.roomDirty()) {
          const saved = await api.saveDesignRoom(
            design.id,
            { geometry, roomVersion: room.version, scene },
            version,
          );
          patchState(store, {
            design: saved.design,
            room: saved.room,
            placed: saved.design.catalogue,
            savedJson: json,
            savedGeometryJson: geometryJson,
            lastSavedAt: Date.now(),
          });
          if (store.dirty()) schedule();
          return true;
        }
        const saved = await api.saveScene(design.id, scene, version);
        // The baseline is what was sent: edits made while the request was in flight stay unsaved and are picked
        // up by the next autosave.
        patchState(store, {
          design: saved,
          placed: saved.catalogue,
          savedJson: json,
          lastSavedAt: Date.now(),
        });
        if (store.dirty()) schedule();
        return true;
      } catch (error) {
        if (error instanceof ApiError && error.status === 412) {
          patchState(store, { conflict: true });
        } else {
          patchState(store, { error: message(error, 'The design could not be saved. It will be retried.') });
        }
        return false;
      } finally {
        patchState(store, { saving: false });
      }
    };

    const saveNow = (): Promise<boolean> => {
      clearTimeout(autosaveTimer);
      const design = store.design();
      if (!design || store.conflict()) return Promise.resolve(false);
      if (pendingSave) return pendingSave;
      pendingSave = doSave(design.version).finally(() => (pendingSave = null));
      return pendingSave;
    };

    function schedule(): void {
      clearTimeout(autosaveTimer);
      if (store.gesture() || store.conflict() || !store.dirty()) return;
      autosaveTimer = setTimeout(() => {
        if (store.dirty() && !store.gesture() && store.problems().length === 0) void saveNow();
      }, AUTOSAVE_DELAY_MS);
    }

    /** Records an edit; steps of one gesture share a merge key and save once the gesture ends. */
    const apply = (next: SceneDocument, mergeKey: string | null = null): void => {
      const history = store.history();
      if (!history || next === history.present.scene) return;
      patchState(store, {
        history: record(history, { ...history.present, scene: next }, mergeKey),
        error: null,
        notice: null,
      });
      // During a drag or turn, autosave waits for endGesture().
      if (!store.gesture()) schedule();
    };

    /** How the item being dragged was turned when the drag began: a wall it only passes doesn't leave it turned. */
    let itemDrag: { id: string; rotationDeg: number } | null = null;

    /** The room before the current wall drag began, so each step is measured from it. */
    let wallDrag: { wallId: string; base: PlannerDocument } | null = null;

    const itemNames = (scene: SceneDocument, ids: readonly string[]): string => {
      const names = ids.map((id) => {
        const item = findItem(scene, id);
        return item?.label ?? store.catalogueById().get(item?.catalogueItemId ?? '')?.name ?? 'an item';
      });
      return names.length > 3
        ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`
        : names.join(', ');
    };

    /** Records a new room shape with the furniture following it (ADR-121), and says what moved. */
    const applyRoom = (base: PlannerDocument, next: RoomGeometry, mergeKey: string | null): void => {
      const history = store.history();
      if (!history) return;
      const change = followRoomChange(base.scene, base.geometry, next);
      patchState(store, {
        history: record(history, { scene: change.scene, geometry: next }, mergeKey),
        error: null,
        notice: roomNotice(change.scene, change.followed, change.movedInside),
      });
      if (!store.gesture()) schedule();
    };

    const roomNotice = (
      scene: SceneDocument,
      followed: readonly string[],
      inside: readonly string[],
    ): string | null => {
      const parts: string[] = [];
      const designs = store.room()?.designCount ?? 1;
      if (designs > 1 && !store.sharedNoticeShown()) {
        parts.push(
          `This room has ${designs} designs. The new shape is theirs too, but their furniture is not moved.`,
        );
        patchState(store, { sharedNoticeShown: true });
      }
      if (followed.length) parts.push(`Moved with the wall: ${itemNames(scene, followed)}.`);
      if (inside.length) parts.push(`Moved inside: ${itemNames(scene, inside)}.`);
      return parts.length ? parts.join(' ') : null;
    };

    const edit = (change: (scene: SceneDocument) => SceneDocument, mergeKey: string | null = null): void => {
      const scene = store.scene();
      if (scene) apply(change(scene), mergeKey);
    };

    const geometry = () => store.geometry();

    return {
      async load(designId: string): Promise<void> {
        clearTimeout(autosaveTimer);
        patchState(store, {
          loading: true,
          notFound: false,
          error: null,
          selectedId: null,
          lastSavedAt: null,
        });
        try {
          const design = await api.getDesign(designId);
          const [room, catalogue, textures] = await Promise.all([
            api.getRoom(design.roomId),
            api.listWholeCatalogue(),
            api.listWallTextures(design.roomId),
          ]);
          patchState(store, { catalogue, textures });
          adopt(design, room);
          markOnce(DESIGN_MARK);
          api.getProject(design.projectId).then(
            (p) => patchState(store, { projectName: p.name, recentColours: p.recentColours }),
            () => undefined,
          );
        } catch (error) {
          if (error instanceof ApiError && error.status === 404) {
            patchState(store, { notFound: true, design: null, history: null });
          } else {
            patchState(store, { error: message(error, 'The design could not be loaded.') });
          }
        } finally {
          patchState(store, { loading: false });
        }
      },

      apply,

      /**
       * A wall-drag step: moves the wall `offsetMm` out of the room (negative: in) from where it was when the drag
       * began, furniture against it following (ADR-121). A position the room cannot take is skipped.
       */
      moveWall(wallId: string, offsetMm: number, phase: 'move' | 'end'): void {
        const history = store.history();
        if (!history) return;
        if (!wallDrag || wallDrag.wallId !== wallId) wallDrag = { wallId, base: history.present };
        const base = wallDrag.base;
        patchState(store, { gesture: phase === 'move' });
        const next = tryMoveWall(base.geometry, wallId, Math.round(offsetMm));
        if (next) applyRoom(base, next, `wall:${wallId}`);
        if (phase === 'end') {
          wallDrag = null;
          this.endGesture();
        }
      },

      /** Sets the room's width (west to east) or length (south to north). False when the room cannot take it. */
      setRoomSize(axis: 'width' | 'length', sizeMm: number): boolean {
        const present = store.history()?.present;
        const next = present ? trySetRoomSize(present.geometry, axis, sizeMm) : null;
        if (!present || !next) return false;
        applyRoom(present, next, null);
        return true;
      },

      /**
       * A Build edit to the room (PLAN 18.4): a shape, the ceiling, an interior wall, a door. Furniture follows as
       * for a wall drag. False when the change gives no room (null) or a room that isn't valid, which is not
       * recorded. Steps sharing `mergeKey` (one drag) undo together; during a drag, autosave waits for endGesture().
       */
      editRoom(
        change: (geometry: RoomGeometry) => RoomGeometry | null,
        mergeKey: string | null = null,
      ): boolean {
        const present = store.history()?.present;
        const next = present ? change(present.geometry) : null;
        if (!present || !next) return false;
        if (next === present.geometry) return true;
        if (validateGeometry(next).length > 0) return false;
        applyRoom(present, next, mergeKey);
        return true;
      },

      /**
       * The room wizard in the planner (PLAN 19.2): a new shape and a new scene (furniture and finishes) as one step,
       * so one undo brings the old room back. False when the geometry isn't valid; nothing is recorded then.
       */
      replaceRoom(geometry: RoomGeometry, scene: SceneDocument): boolean {
        const history = store.history();
        if (!history || validateGeometry(geometry).length > 0) return false;
        patchState(store, {
          history: record(history, { geometry, scene }, null),
          selectedId: null,
          error: null,
          notice: null,
        });
        schedule();
        return true;
      },

      /** Starts or ends a drag that records several steps as one (an interior wall moving, say). */
      setGesture(on: boolean): void {
        if (on) patchState(store, { gesture: true });
        else this.endGesture();
      },

      /** Moves everything outside the walls just inside them. Returns how many moved. */
      moveAllInside(): number {
        const present = store.history()?.present;
        if (!present) return 0;
        const result = moveInside(present.scene, present.geometry);
        if (result.moved.length) apply(result.scene);
        const left = store.outsideIds().size;
        patchState(store, {
          notice: result.moved.length
            ? `Moved inside: ${itemNames(result.scene, result.moved)}.${left ? ` ${left} too big to fit stayed put.` : ''}`
            : 'Nothing could be moved inside.',
        });
        return result.moved.length;
      },

      /** Removes the extra copies of items placed more than once in nearly one spot. Returns how many went. */
      tidyDuplicates(): number {
        const scene = store.scene();
        if (!scene) return 0;
        const extras = new Set(store.duplicates().flatMap((group) => group.slice(1)));
        if (!extras.size) return 0;
        apply({ ...scene, items: scene.items.filter((i) => !extras.has(i.id)) });
        if (store.selectedId() && extras.has(store.selectedId() as string))
          patchState(store, { selectedId: null });
        patchState(store, {
          notice: `Removed ${extras.size} duplicate ${extras.size === 1 ? 'item' : 'items'}.`,
        });
        return extras.size;
      },

      dismissNotice(): void {
        patchState(store, { notice: null });
      },

      /** Shows a message in the notice strip (a typed size the room could not take, say). */
      say(text: string): void {
        patchState(store, { notice: text });
      },

      /** Adds a dimension line to the design (ADR-126). False when it is too short or the design has the most. */
      addMeasure(a: Point, b: Point): boolean {
        const scene = store.scene();
        const result = scene ? addMeasure(scene, a, b) : null;
        if (!result) {
          if (scene)
            patchState(store, {
              notice: 'That line is too short, or this design has as many as it can hold.',
            });
          return false;
        }
        apply(result.scene);
        return true;
      },

      moveMeasure(id: string, a: Point, b: Point): void {
        const scene = store.scene();
        if (scene) apply(updateMeasure(scene, id, a, b));
      },

      removeMeasure(id: string): void {
        const scene = store.scene();
        if (scene) apply(removeMeasure(scene, id));
      },

      endGesture(): void {
        const history = store.history();
        if (history) patchState(store, { history: seal(history), gesture: false });
        itemDrag = null;
        schedule();
      },

      undo(): void {
        const history = store.history();
        if (!history) return;
        patchState(store, { history: undo(history) });
        if (store.selectedId() && !store.selectedItem()) patchState(store, { selectedId: null });
        schedule();
      },

      redo(): void {
        const history = store.history();
        if (!history) return;
        patchState(store, { history: redo(history) });
        if (store.selectedId() && !store.selectedItem()) patchState(store, { selectedId: null });
        schedule();
      },

      select(id: string | null): void {
        patchState(store, { selectedId: id });
      },

      /** Adds a catalogue item at `at` (the room's middle by default), snapped against a nearby wall. */
      add(catalogueItemId: string, at?: Point): string | null {
        const scene = store.scene();
        const item = store.catalogueById().get(catalogueItemId);
        const room = geometry();
        if (!scene || !item || !room) return null;
        const placeable = {
          id: item.id,
          widthMm: item.widthMm,
          depthMm: item.depthMm,
          heightMm: item.heightMm,
          minScale: item.minScale,
          maxScale: item.maxScale,
          variants: item.variants.map((v) => v.name),
          elevationMm: item.elevationMm,
        };
        // Dropped: where the user let go. Pressed: the free spot nearest the middle of the room.
        const point =
          at ??
          freeSpot(
            scene,
            room,
            {
              rotationDeg: 0,
              dimensionsMm: { w: item.widthMm, d: item.depthMm, h: item.heightMm },
              elevationMm: item.elevationMm,
            },
            roomCentre(room),
          );
        const added = addItem(scene, placeable, point, 0);
        if (!added) {
          patchState(store, { error: 'A design can hold at most 200 items.' });
          return null;
        }
        // Against a nearby wall, unless that makes it overlap something that the unsnapped spot did not.
        let next = added.scene;
        const snap = snapToWalls(point, 0, item.widthMm, item.depthMm, room);
        if (snap) {
          const snapped = rotateItem(moveItem(next, added.id, snap.position), added.id, snap.rotationDeg);
          const warned = (s: SceneDocument) => warnedItemIds(layoutWarnings(s, room)).has(added.id);
          if (!warned(snapped) || warned(next)) next = snapped;
        }
        apply(next);
        patchState(store, { selectedId: added.id });
        return added.id;
      },

      /**
       * A drag step: moves the item, snapping it against walls. Its centre stays within the room's extent, however far
       * out the pointer goes: towards the horizon in 3D, a few pixels are tens of metres.
       */
      dragTo(id: string, pointed: Point, phase: 'move' | 'end', snap = true): void {
        const scene = store.scene();
        const item = scene ? findItem(scene, id) : undefined;
        const room = geometry();
        if (!scene || !item || item.locked || !room) return;
        patchState(store, { gesture: phase === 'move' });
        if (itemDrag?.id !== id) itemDrag = { id, rotationDeg: item.rotationDeg };
        const { w, d } = item.dimensionsMm;
        const extent = extentOf(roomPolygon(room));
        const centre = {
          x: Math.min(Math.max(pointed.x, extent.minX), extent.maxX),
          y: Math.min(Math.max(pointed.y, extent.minY), extent.maxY),
        };
        const turn = itemDrag.rotationDeg;
        const snapped = snap
          ? snapToWalls(centre, turn, w, d, room, WALL_SNAP_DISTANCE_MM, WALL_DRAG_SNAP_MM)
          : null;
        const next = rotateItem(
          moveItem(scene, id, snapped?.position ?? centre),
          id,
          snapped?.rotationDeg ?? turn,
        );
        apply(next, `drag:${id}`);
        if (phase === 'end') this.endGesture();
      },

      /** A rotate-handle step: snaps to 15 degrees unless `free`. */
      rotateTo(id: string, degrees: number, phase: 'move' | 'end', free = false): void {
        patchState(store, { gesture: phase === 'move' });
        edit((s) => rotateItem(s, id, free ? degrees : snapDegrees(degrees)), `rotate:${id}`);
        if (phase === 'end') this.endGesture();
      },

      rotateBy(id: string, stepDeg: number): void {
        const item = store.scene() ? findItem(store.scene() as SceneDocument, id) : undefined;
        if (item) edit((s) => rotateItem(s, id, snapDegrees(item.rotationDeg + stepDeg, Math.abs(stepDeg))));
      },

      setRotation(id: string, degrees: number): void {
        edit((s) => rotateItem(s, id, normaliseDegrees(degrees)));
      },

      /** Arrow-key nudges, in plan millimetres. */
      nudge(id: string, dx: number, dy: number): void {
        const item = store.scene() ? findItem(store.scene() as SceneDocument, id) : undefined;
        if (item)
          edit((s) => moveItem(s, id, { x: item.position.x + dx, y: item.position.y + dy }), `nudge:${id}`);
      },

      resize(id: string, size: Partial<SceneDimensions>): void {
        const item = store.scene() ? findItem(store.scene() as SceneDocument, id) : undefined;
        const bounds = item ? store.boundsOf()(item.catalogueItemId) : undefined;
        if (item && bounds) edit((s) => resizeItem(s, id, size, bounds));
      },

      resetSize(id: string): void {
        const item = store.scene() ? findItem(store.scene() as SceneDocument, id) : undefined;
        const bounds = item ? store.boundsOf()(item.catalogueItemId) : undefined;
        if (item && bounds) edit((s) => resetItemSize(s, id, bounds));
      },

      setElevation(id: string, elevationMm: number): void {
        edit((s) => setElevation(s, id, elevationMm));
      },

      setVariant(id: string, variant: string | null): void {
        edit((s) => setVariant(s, id, variant));
      },

      /** Names an item, or removes its name when empty (ADR-119). */
      setLabel(id: string, label: string): void {
        edit((s) => setLabel(s, id, label));
      },

      /** Swaps an item for another catalogue model in the same spot. False when nothing changed (locked, unknown). */
      replaceWith(id: string, catalogueItemId: string): boolean {
        const item = store.catalogueById().get(catalogueItemId);
        const scene = store.scene();
        if (!item || !scene) return false;
        const next = replaceItem(scene, id, {
          id: item.id,
          widthMm: item.widthMm,
          depthMm: item.depthMm,
          heightMm: item.heightMm,
          minScale: item.minScale,
          maxScale: item.maxScale,
          variants: item.variants.map((v) => v.name),
          elevationMm: item.elevationMm,
        });
        if (next === scene) return false;
        apply(next);
        return true;
      },

      toggleLock(id: string): void {
        const item = store.selectedItem();
        if (item?.id === id) edit((s) => setLocked(s, id, !item.locked));
      },

      duplicate(id: string): void {
        const scene = store.scene();
        const copy = scene ? duplicateItem(scene, id) : null;
        if (copy) {
          apply(copy.scene);
          patchState(store, { selectedId: copy.id });
        }
      },

      remove(id: string): void {
        const scene = store.scene();
        if (!scene) return;
        const next = removeItem(scene, id);
        if (next !== scene) {
          apply(next);
          if (store.selectedId() === id) patchState(store, { selectedId: null });
        }
      },

      /** Paints one wall (or all, with null) and remembers the colour for this project. */
      paintWall(wallId: string | null, finish: WallFinish): void {
        edit((s) => setWallFinish(s, wallId, finish));
        if (finish.kind === 'paint') this.rememberColour(finish.colour);
      },

      setFloor(materialId: string, rotationDeg?: number): void {
        edit((s) => setFloor(s, materialId, rotationDeg));
      },

      setCeiling(colour: string): void {
        edit((s) => setCeilingColour(s, colour));
        this.rememberColour(colour);
      },

      setLighting(mode: LightingMode): void {
        edit((s) => setLighting(s, mode));
      },

      rememberColour(colour: string): void {
        const project = store.design()?.projectId;
        const colours = pushRecentColour(store.recentColours(), colour);
        if (JSON.stringify(colours) === JSON.stringify(store.recentColours())) return;
        patchState(store, { recentColours: colours });
        clearTimeout(coloursTimer);
        if (project) {
          coloursTimer = setTimeout(
            () => void api.saveRecentColours(project, colours).catch(() => undefined),
            RECENT_COLOURS_DELAY_MS,
          );
        }
      },

      save: saveNow,

      /** Conflict: drop local edits and load the version saved elsewhere. */
      async discardAndReload(): Promise<void> {
        const design = store.design();
        if (design) await this.load(design.id);
      },

      /** Conflict: save this version over the newer one (and this room shape, when it changed). */
      async overwrite(): Promise<boolean> {
        const design = store.design();
        const room = store.room();
        if (!design || !room) return false;
        try {
          const [latest, latestRoom] = await Promise.all([
            api.getDesign(design.id),
            store.roomDirty() ? api.getRoom(room.id) : Promise.resolve(room),
          ]);
          patchState(store, {
            design: { ...design, version: latest.version },
            room: { ...room, version: latestRoom.version },
            conflict: false,
          });
          return await saveNow();
        } catch (error) {
          patchState(store, { error: message(error, 'The design could not be saved.') });
          return false;
        }
      },

      setUnits(units: LengthUnits): void {
        patchState(store, { units });
      },

      /** Before leaving: saves pending edits. False when they could not be saved (conflict, problems, error). */
      async flush(): Promise<boolean> {
        if (pendingSave) await pendingSave;
        if (!store.dirty()) return true;
        if (store.conflict() || store.problems().length > 0) return false;
        return saveNow();
      },

      dismissError(): void {
        patchState(store, { error: null });
      },

      /** Shows a problem that did not come from the store itself (an export that failed). */
      reportError(error: string): void {
        patchState(store, { error });
      },

      /** Fresh signed URLs for wall textures and models (they expire after a few minutes). */
      async refreshMedia(): Promise<void> {
        const design = store.design();
        if (!design) return;
        try {
          const [fresh, textures, catalogue] = await Promise.all([
            api.getDesign(design.id),
            api.listWallTextures(design.roomId),
            api.listWholeCatalogue(),
          ]);
          patchState(store, { placed: fresh.catalogue, textures, catalogue });
        } catch {
          // Try again on the next failure.
        }
      },

      dispose(): void {
        clearTimeout(autosaveTimer);
        clearTimeout(coloursTimer);
      },
    };
  }),
  withHooks({
    onDestroy(store) {
      store.dispose();
    },
  }),
);
