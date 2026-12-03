import { computed, inject } from '@angular/core';
import { patchState, signalStore, withComputed, withMethods, withState } from '@ngrx/signals';
import { ApiError } from '@spacecraft/shared/data-access';
import type { DesignSummary } from '@spacecraft/shared/models';
import { ProjectsApi } from './projects-api';

/** The server's per-room limit (DesignRules.MaxDesignsPerRoom); the server enforces it, this only informs the UI. */
export const MAX_DESIGNS_PER_ROOM = 20;
export const DESIGN_NAME_MAX_LENGTH = 100;

interface RoomDesignsState {
  readonly roomId: string | null;
  readonly designs: readonly DesignSummary[];
  readonly loading: boolean;
  /** A create, duplicate, rename or delete is in flight. */
  readonly busy: boolean;
  readonly error: string | null;
}

/**
 * "Proposal A", "Proposal B", … : the first letter no design in the room uses yet (then "Proposal 27", …), so a new
 * design gets a sensible name the user can keep or change.
 */
export function nextProposalName(designs: readonly Pick<DesignSummary, 'name'>[]): string {
  const taken = new Set(designs.map((d) => d.name.trim().toLowerCase()));
  for (let i = 0; i < 26; i++) {
    const name = `Proposal ${String.fromCharCode(65 + i)}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
  for (let n = 27; ; n++) {
    if (!taken.has(`proposal ${n}`)) return `Proposal ${n}`;
  }
}

/** Room page: a room's designs (the current state first, then proposals oldest first) and their management. */
export const RoomDesignsStore = signalStore(
  withState<RoomDesignsState>({ roomId: null, designs: [], loading: false, busy: false, error: null }),
  withComputed((store) => ({
    current: computed(() => store.designs().find((d) => d.isCurrentState) ?? null),
    proposals: computed(() => store.designs().filter((d) => !d.isCurrentState)),
    atLimit: computed(() => store.designs().length >= MAX_DESIGNS_PER_ROOM),
    suggestedName: computed(() => nextProposalName(store.designs())),
  })),
  withMethods((store, api = inject(ProjectsApi)) => {
    const message = (error: unknown, fallback: string): string =>
      error instanceof ApiError
        ? error.code === 'design_limit_reached'
          ? `A room can have at most ${MAX_DESIGNS_PER_ROOM} designs. Delete one to make another.`
          : (Object.values(error.fieldErrors)[0]?.[0] ?? error.userMessage)
        : fallback;

    const sorted = (designs: readonly DesignSummary[]): DesignSummary[] =>
      [...designs].sort(
        (a, b) =>
          Number(b.isCurrentState) - Number(a.isCurrentState) || a.createdAt.localeCompare(b.createdAt),
      );

    /** Runs one change; returns its result, or null with the error shown. */
    const run = async <T>(work: () => Promise<T>, fallback: string): Promise<T | null> => {
      patchState(store, { busy: true, error: null });
      try {
        return await work();
      } catch (error) {
        patchState(store, { error: message(error, fallback) });
        return null;
      } finally {
        patchState(store, { busy: false });
      }
    };

    return {
      async load(roomId: string): Promise<void> {
        patchState(store, { roomId, loading: true, error: null });
        try {
          const designs = await api.listDesigns(roomId);
          if (store.roomId() === roomId) patchState(store, { designs: sorted(designs) });
        } catch (error) {
          if (store.roomId() === roomId) {
            patchState(store, { error: message(error, 'The designs could not be loaded.') });
          }
        } finally {
          if (store.roomId() === roomId) patchState(store, { loading: false });
        }
      },

      /** A new design: a copy of `fromId`'s scene, or blank (the room as it is) without one. */
      async create(name: string, fromId: string | null): Promise<DesignSummary | null> {
        const roomId = store.roomId();
        if (!roomId) return null;
        const created = await run(
          () => (fromId ? api.duplicateDesign(fromId, name) : api.createDesign(roomId, name)),
          'The design could not be created.',
        );
        if (created) patchState(store, { designs: sorted([...store.designs(), created]) });
        return created;
      },

      async rename(design: DesignSummary, name: string): Promise<boolean> {
        const renamed = await run(
          () => api.renameDesign(design.id, name, design.version),
          'The design could not be renamed.',
        );
        if (!renamed) {
          // A 412 means it changed elsewhere: show the latest names.
          void this.load(design.roomId);
          return false;
        }
        patchState(store, { designs: store.designs().map((d) => (d.id === renamed.id ? renamed : d)) });
        return true;
      },

      async remove(design: DesignSummary): Promise<boolean> {
        const done = await run(async () => {
          await api.deleteDesign(design.id);
          return true;
        }, 'The design could not be deleted.');
        if (!done) return false;
        patchState(store, { designs: store.designs().filter((d) => d.id !== design.id) });
        return true;
      },

      dismissError(): void {
        patchState(store, { error: null });
      },
    };
  }),
);
