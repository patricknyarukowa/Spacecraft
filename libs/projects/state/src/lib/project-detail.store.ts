import { computed, inject } from '@angular/core';
import { patchState, signalStore, withComputed, withMethods, withState } from '@ngrx/signals';
import { ApiError } from '@spacecraft/shared/data-access';
import type {
  CreateRoomRequest,
  ProjectResponse,
  RoomResponse,
  RoomTemplateResponse,
  UpdateProjectRequest,
  UpdateRoomRequest,
} from '@spacecraft/shared/models';
import { ProjectsApi } from './projects-api';

export interface Floor {
  readonly level: number;
  readonly label: string;
  readonly rooms: readonly RoomResponse[];
}

interface ProjectDetailState {
  readonly project: ProjectResponse | null;
  readonly rooms: readonly RoomResponse[];
  readonly templates: readonly RoomTemplateResponse[] | null;
  readonly loading: boolean;
  readonly notFound: boolean;
  readonly error: string | null;
}

/** The server's room order: by floor, then position within the floor. */
export function sortRooms(rooms: readonly RoomResponse[]): RoomResponse[] {
  return [...rooms].sort(
    (a, b) => a.floorLevel - b.floorLevel || a.sortOrder - b.sortOrder || a.id.localeCompare(b.id),
  );
}

export function floorLabel(level: number): string {
  if (level === 0) return 'Ground floor';
  if (level < 0) return level === -1 ? 'Basement' : `Basement ${-level}`;
  return level === 1 ? 'First floor' : `Floor ${level}`;
}

export function groupByFloor(rooms: readonly RoomResponse[]): Floor[] {
  const floors = new Map<number, RoomResponse[]>();
  for (const room of sortRooms(rooms)) {
    floors.set(room.floorLevel, [...(floors.get(room.floorLevel) ?? []), room]);
  }
  return [...floors].map(([level, list]) => ({ level, label: floorLabel(level), rooms: list }));
}

/**
 * Moves a room one place up (-1) or down (+1) among the rooms on its floor and returns the whole new order,
 * or null when it can't move (already first or last on its floor).
 */
export function moveRoom(rooms: readonly RoomResponse[], id: string, delta: -1 | 1): RoomResponse[] | null {
  const ordered = sortRooms(rooms);
  const index = ordered.findIndex((r) => r.id === id);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= ordered.length) {
    return null;
  }
  if (ordered[target].floorLevel !== ordered[index].floorLevel) {
    return null;
  }
  [ordered[index], ordered[target]] = [ordered[target], ordered[index]];
  return ordered.map((room, i) => ({ ...room, sortOrder: i }));
}

/** One project with its rooms. Room-type projects have exactly one room, created with the project. */
export const ProjectDetailStore = signalStore(
  withState<ProjectDetailState>({
    project: null,
    rooms: [],
    templates: null,
    loading: false,
    notFound: false,
    error: null,
  }),
  withComputed((store) => ({
    floors: computed(() => groupByFloor(store.rooms())),
    canAddRoom: computed(() => {
      const project = store.project();
      return !!project && project.type === 'house' && store.rooms().length < 50;
    }),
  })),
  withMethods((store, api = inject(ProjectsApi)) => {
    const fail = (error: unknown): ApiError => {
      const apiError = ApiError.from(error);
      patchState(store, { error: apiError.userMessage });
      return apiError;
    };
    const setRooms = (rooms: readonly RoomResponse[]): void => {
      const project = store.project();
      patchState(store, {
        rooms: sortRooms(rooms),
        project: project ? { ...project, roomCount: rooms.length } : project,
      });
    };

    return {
      async load(projectId: string): Promise<void> {
        patchState(store, { loading: true, error: null, notFound: false });
        try {
          const [project, rooms] = await Promise.all([api.getProject(projectId), api.listRooms(projectId)]);
          patchState(store, { project, rooms: sortRooms(rooms), loading: false });
        } catch (error) {
          const apiError = ApiError.from(error);
          patchState(store, {
            loading: false,
            notFound: apiError.status === 404,
            error: apiError.status === 404 ? null : apiError.userMessage,
          });
        }
      },
      async loadTemplates(): Promise<void> {
        if (store.templates()) {
          return;
        }
        try {
          patchState(store, { templates: await api.listTemplates() });
        } catch (error) {
          fail(error);
        }
      },
      /** Throws {@link ApiError} so a form can show field errors. */
      async updateProject(request: UpdateProjectRequest): Promise<ProjectResponse> {
        const project = store.project();
        if (!project) throw new Error('No project loaded.');
        const updated = await api.updateProject(project.id, request, project.version);
        patchState(store, { project: updated });
        return updated;
      },
      async deleteProject(): Promise<boolean> {
        const project = store.project();
        if (!project) return false;
        try {
          await api.deleteProject(project.id);
          return true;
        } catch (error) {
          fail(error);
          return false;
        }
      },
      /** Throws {@link ApiError} so a form can show field errors. */
      async createRoom(request: CreateRoomRequest): Promise<RoomResponse> {
        const project = store.project();
        if (!project) throw new Error('No project loaded.');
        const room = await api.createRoom(project.id, request);
        setRooms([...store.rooms(), room]);
        return room;
      },
      /** Throws {@link ApiError} so a form can show field errors. */
      async updateRoom(id: string, request: UpdateRoomRequest): Promise<RoomResponse> {
        const room = await api.updateRoom(id, request);
        setRooms(store.rooms().map((r) => (r.id === id ? room : r)));
        return room;
      },
      async deleteRoom(id: string): Promise<boolean> {
        patchState(store, { error: null });
        try {
          await api.deleteRoom(id);
          setRooms(store.rooms().filter((r) => r.id !== id));
          return true;
        } catch (error) {
          fail(error);
          return false;
        }
      },
      /** Optimistic: the list moves at once and goes back if the server refuses. */
      async moveRoom(id: string, delta: -1 | 1): Promise<void> {
        const project = store.project();
        const before = store.rooms();
        const next = project ? moveRoom(before, id, delta) : null;
        if (!project || !next) return;
        patchState(store, { rooms: next, error: null });
        try {
          setRooms(
            await api.reorderRooms(
              project.id,
              next.map((r) => r.id),
            ),
          );
        } catch (error) {
          patchState(store, { rooms: before });
          fail(error);
        }
      },
      clearError(): void {
        patchState(store, { error: null });
      },
    };
  }),
);
