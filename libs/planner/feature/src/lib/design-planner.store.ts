import { computed, inject } from '@angular/core';
import { patchState, signalStore, withComputed, withHooks, withMethods, withState } from '@ngrx/signals';
import {
  addItem,
  type CatalogueBounds,
  createHistory,
  duplicateItem,
  findItem,
  freeSpot,
  type History,
  layoutWarnings,
  type LengthUnits,
  type LightingMode,
  moveItem,
  normaliseDegrees,
  type Point,
  pushRecentColour,
  record,
  redo,
  removeItem,
  resetItemSize,
  resizeItem,
  roomCentre,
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
  undo,
  validateScene,
  warnedItemIds,
} from '@spacecraft/planner/engine';
import { ProjectsApi } from '@spacecraft/projects/state';
import { DESIGN_MARK, markOnce } from './design-view-3d';
import { ApiError } from '@spacecraft/shared/data-access';
import type {
  CatalogueItemResponse,
  DesignResponse,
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
  readonly history: History<SceneDocument> | null;
  /** The scene as last loaded or saved (JSON), to tell whether there are unsaved changes. */
  readonly savedJson: string | null;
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
    const scene = computed(() => store.history()?.present ?? null);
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
      const room = store.room();
      return s && room ? layoutWarnings(s, room.geometry) : [];
    });
    return {
      scene,
      catalogueById,
      boundsOf,
      warnings,
      warnedIds: computed(() => warnedItemIds(warnings())),
      problems: computed(() => {
        const s = scene();
        return s ? validateScene(s, boundsOf()) : EMPTY;
      }),
      dirty: computed(() => {
        const s = scene();
        return !!s && store.savedJson() !== null && JSON.stringify(s) !== store.savedJson();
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
        () => new Map((store.room()?.geometry.walls ?? []).map((w, i) => [w.id, `Wall ${i + 1}`] as const)),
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

    const adopt = (design: DesignResponse): void => {
      patchState(store, {
        design,
        placed: design.catalogue,
        savedJson: JSON.stringify(design.scene),
        history: createHistory(design.scene),
        conflict: false,
      });
    };

    const doSave = async (version: string): Promise<boolean> => {
      const design = store.design();
      const scene = store.scene();
      if (!design || !scene) return false;
      if (store.problems().length > 0) {
        patchState(store, { error: store.problems()[0] });
        return false;
      }
      const json = JSON.stringify(scene);
      patchState(store, { saving: true, error: null });
      try {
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
      if (!history || next === history.present) return;
      patchState(store, { history: record(history, next, mergeKey), error: null });
      // During a drag or turn, autosave waits for endGesture().
      if (!store.gesture()) schedule();
    };

    const edit = (change: (scene: SceneDocument) => SceneDocument, mergeKey: string | null = null): void => {
      const scene = store.scene();
      if (scene) apply(change(scene), mergeKey);
    };

    const geometry = () => store.room()?.geometry ?? null;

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
          patchState(store, { room, catalogue, textures });
          adopt(design);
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

      endGesture(): void {
        const history = store.history();
        if (history) patchState(store, { history: seal(history), gesture: false });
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

      /** A drag step: moves the item, snapping it against walls within 150 mm. */
      dragTo(id: string, centre: Point, phase: 'move' | 'end', snap = true): void {
        const scene = store.scene();
        const item = scene ? findItem(scene, id) : undefined;
        const room = geometry();
        if (!scene || !item || item.locked || !room) return;
        patchState(store, { gesture: phase === 'move' });
        const snapped = snap
          ? snapToWalls(centre, item.rotationDeg, item.dimensionsMm.w, item.dimensionsMm.d, room)
          : null;
        let next = moveItem(scene, id, snapped?.position ?? centre);
        if (snapped) next = rotateItem(next, id, snapped.rotationDeg);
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

      /** Conflict: save this version over the newer one. */
      async overwrite(): Promise<boolean> {
        const design = store.design();
        if (!design) return false;
        try {
          const latest = await api.getDesign(design.id);
          patchState(store, { design: { ...design, version: latest.version }, conflict: false });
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
