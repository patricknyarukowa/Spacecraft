import { HttpClient, HttpEventType, HttpHeaders, type HttpEvent } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { API_CONFIG, ApiError, apiUrl, toParams } from '@spacecraft/shared/data-access';
import type {
  CatalogueCategory,
  CatalogueItemResponse,
  CatalogueListsResponse,
  CreateProjectRequest,
  CreateRoomRequest,
  CreateRoomsBatchRequest,
  CreateWallTextureRequest,
  DesignResponse,
  DesignRoomResponse,
  DesignSummary,
  FindRoomsResponse,
  FloorPlanResponse,
  HouseResponse,
  HouseVersionResponse,
  HouseVersionSummary,
  SaveHouseRequest,
  SaveHouseResponse,
  PagedResponseOfCatalogueItemResponse,
  PagedResponseOfProjectResponse,
  PhotoResponse,
  ProjectResponse,
  ProjectType,
  UpdateDesignRoomRequest,
  UpdateFloorPlanRequest,
  RecentColoursResponse,
  RoomGeometry,
  RoomResponse,
  RoomTemplateResponse,
  SceneDocument,
  UpdateProjectRequest,
  UpdateRoomRequest,
  WallTextureResponse,
} from '@spacecraft/shared/models';
import { Observable, filter, firstValueFrom, map } from 'rxjs';

/** Sortable project columns; a leading '-' sorts descending (the server allow-lists the names). */
export type ProjectSort = 'name' | 'createdAt' | 'updatedAt';

export interface ProjectQuery {
  readonly search?: string | null;
  readonly type?: ProjectType | null;
  readonly sort?: `${'' | '-'}${ProjectSort}` | null;
  /** `true` lists projects deleted within the restore window (the "recently deleted" view). */
  readonly deleted?: boolean | null;
  readonly page?: number | null;
  readonly pageSize?: number | null;
}

export interface CatalogueQuery {
  readonly category?: CatalogueCategory | null;
  readonly search?: string | null;
  readonly maxWidthMm?: number | null;
  readonly maxDepthMm?: number | null;
  readonly page?: number | null;
  readonly pageSize?: number | null;
}

/** Progress of one upload: `progress` is 0..1 while sending; `photo` arrives when the server has processed it. */
export type UploadEvent =
  | { readonly kind: 'progress'; readonly progress: number }
  | { readonly kind: 'done'; readonly photo: PhotoResponse };

/**
 * Typed client for projects, rooms, photos, designs and the furniture catalogue. Every call carries the access token through the auth interceptor;
 * the server enforces ownership (404 for anything that isn't yours), so this client is not a security boundary.
 * Failures become {@link ApiError}.
 */
@Injectable({ providedIn: 'root' })
export class ProjectsApi {
  private readonly http = inject(HttpClient);
  private readonly config = inject(API_CONFIG);

  // ---- Projects
  listProjects(query: ProjectQuery): Promise<PagedResponseOfProjectResponse> {
    return this.call(
      this.http.get<PagedResponseOfProjectResponse>(this.url('/projects'), { params: toParams(query) }),
    );
  }

  getProject(id: string): Promise<ProjectResponse> {
    return this.call(this.http.get<ProjectResponse>(this.url(`/projects/${enc(id)}`)));
  }

  createProject(request: CreateProjectRequest): Promise<ProjectResponse> {
    return this.call(this.http.post<ProjectResponse>(this.url('/projects'), request));
  }

  /** `version` is the last-seen version: a stale one fails with 412 instead of overwriting newer edits. */
  updateProject(id: string, request: UpdateProjectRequest, version: string): Promise<ProjectResponse> {
    return this.call(
      this.http.put<ProjectResponse>(this.url(`/projects/${enc(id)}`), request, {
        headers: ifMatch(version),
      }),
    );
  }

  /** Soft delete: the project can be restored for 30 days. */
  deleteProject(id: string): Promise<void> {
    return this.call(this.http.delete<void>(this.url(`/projects/${enc(id)}`)));
  }

  restoreProject(id: string): Promise<ProjectResponse> {
    return this.call(this.http.post<ProjectResponse>(this.url(`/projects/${enc(id)}/restore`), null));
  }

  // ---- Rooms
  listRooms(projectId: string): Promise<RoomResponse[]> {
    return this.call(this.http.get<RoomResponse[]>(this.url(`/projects/${enc(projectId)}/rooms`)));
  }

  getRoom(id: string): Promise<RoomResponse> {
    return this.call(this.http.get<RoomResponse>(this.url(`/rooms/${enc(id)}`)));
  }

  createRoom(projectId: string, request: CreateRoomRequest): Promise<RoomResponse> {
    return this.call(this.http.post<RoomResponse>(this.url(`/projects/${enc(projectId)}/rooms`), request));
  }

  /** Rooms traced from a floor plan (ADR-138, ADR-139): all are created, or none. */
  createRoomsBatch(projectId: string, request: CreateRoomsBatchRequest): Promise<RoomResponse[]> {
    return this.call(
      this.http.post<RoomResponse[]>(this.url(`/projects/${enc(projectId)}/rooms/batch`), request),
    );
  }

  updateRoom(id: string, request: UpdateRoomRequest): Promise<RoomResponse> {
    return this.call(this.http.patch<RoomResponse>(this.url(`/rooms/${enc(id)}`), request));
  }

  /**
   * Saves the floor plan. `version` is required: a stale one fails with 412 (someone saved in between). The
   * server validates, normalises and stamps the geometry; removed walls lose their photo tags and textures.
   */
  updateGeometry(id: string, geometry: RoomGeometry, version: string): Promise<RoomResponse> {
    return this.call(
      this.http.put<RoomResponse>(this.url(`/rooms/${enc(id)}/geometry`), geometry, {
        headers: ifMatch(version),
      }),
    );
  }

  /** Permanent: the room's photos are queued for deletion. */
  deleteRoom(id: string): Promise<void> {
    return this.call(this.http.delete<void>(this.url(`/rooms/${enc(id)}`)));
  }

  reorderRooms(projectId: string, roomIds: readonly string[]): Promise<RoomResponse[]> {
    return this.call(
      this.http.put<RoomResponse[]>(this.url(`/projects/${enc(projectId)}/rooms/order`), { roomIds }),
    );
  }

  /** Active room templates (built-in and admin-made) to start a room from. */
  listTemplates(): Promise<RoomTemplateResponse[]> {
    return this.call(this.http.get<RoomTemplateResponse[]>(this.url('/room-templates')));
  }

  // ---- Photos
  listPhotos(roomId: string): Promise<PhotoResponse[]> {
    return this.call(this.http.get<PhotoResponse[]>(this.url(`/rooms/${enc(roomId)}/photos`)));
  }

  getPhoto(id: string): Promise<PhotoResponse> {
    return this.call(this.http.get<PhotoResponse>(this.url(`/photos/${enc(id)}`)));
  }

  /** `wallTag` is a wall id from the room's geometry, or null to clear the tag. */
  tagPhoto(id: string, wallTag: string | null): Promise<PhotoResponse> {
    return this.call(this.http.patch<PhotoResponse>(this.url(`/photos/${enc(id)}`), { wallTag }));
  }

  deletePhoto(id: string): Promise<void> {
    return this.call(this.http.delete<void>(this.url(`/photos/${enc(id)}`)));
  }

  // ---- Floor plans (ADR-138, ADR-139): images to trace rooms from, handled like photos
  listFloorPlans(projectId: string): Promise<FloorPlanResponse[]> {
    return this.call(this.http.get<FloorPlanResponse[]>(this.url(`/projects/${enc(projectId)}/floor-plans`)));
  }

  getFloorPlan(id: string): Promise<FloorPlanResponse> {
    return this.call(this.http.get<FloorPlanResponse>(this.url(`/floor-plans/${enc(id)}`)));
  }

  /** The server re-encodes the image like a photo; it needs current photo consent. */
  uploadFloorPlan(projectId: string, file: Blob, fileName: string): Promise<FloorPlanResponse> {
    const form = new FormData();
    form.append('file', file, fileName);
    return this.call(
      this.http.post<FloorPlanResponse>(this.url(`/projects/${enc(projectId)}/floor-plans`), form),
    );
  }

  /** Saves the scale, turn, floor and draft. A stale `version` fails with 412. */
  updateFloorPlan(id: string, request: UpdateFloorPlanRequest, version: string): Promise<FloorPlanResponse> {
    return this.call(
      this.http.put<FloorPlanResponse>(this.url(`/floor-plans/${enc(id)}`), request, {
        headers: ifMatch(version),
      }),
    );
  }

  /** Rooms traced from the plan stay, with their positions. */
  /** Rooms found on the plan by our own server, as suggestions; nothing is saved (PLAN 22.2). */
  findRooms(id: string): Promise<FindRoomsResponse> {
    return this.call(this.http.post<FindRoomsResponse>(this.url(`/floor-plans/${enc(id)}/find-rooms`), null));
  }

  deleteFloorPlan(id: string): Promise<void> {
    return this.call(this.http.delete<void>(this.url(`/floor-plans/${enc(id)}`)));
  }

  // ---- Wall textures
  listWallTextures(roomId: string): Promise<WallTextureResponse[]> {
    return this.call(this.http.get<WallTextureResponse[]>(this.url(`/rooms/${enc(roomId)}/wall-textures`)));
  }

  /** Rectifies the marked wall from a stored photo; it replaces the wall's previous texture. */
  createWallTexture(photoId: string, request: CreateWallTextureRequest): Promise<WallTextureResponse> {
    return this.call(
      this.http.post<WallTextureResponse>(this.url(`/photos/${enc(photoId)}/wall-textures`), request),
    );
  }

  deleteWallTexture(id: string): Promise<void> {
    return this.call(this.http.delete<void>(this.url(`/wall-textures/${enc(id)}`)));
  }

  // ---- Designs (Phase 6)
  listDesigns(roomId: string): Promise<DesignSummary[]> {
    return this.call(this.http.get<DesignSummary[]>(this.url(`/rooms/${enc(roomId)}/designs`)));
  }

  /** The design, its scene and every catalogue item the scene places (retired ones included). */
  getDesign(id: string): Promise<DesignResponse> {
    return this.call(this.http.get<DesignResponse>(this.url(`/designs/${enc(id)}`)));
  }

  /** Replaces the scene. `version` is required: a stale one fails with 412 (saved on another device). */
  saveScene(id: string, scene: SceneDocument, version: string): Promise<DesignResponse> {
    return this.call(
      this.http.put<DesignResponse>(this.url(`/designs/${enc(id)}/scene`), scene, {
        headers: ifMatch(version),
      }),
    );
  }

  /**
   * Saves a new room shape together with this design's scene, in one transaction (ADR-121). `version` is the design's
   * and `request.roomVersion` the room's: either stale fails with 412.
   */
  saveDesignRoom(id: string, request: UpdateDesignRoomRequest, version: string): Promise<DesignRoomResponse> {
    return this.call(
      this.http.put<DesignRoomResponse>(this.url(`/designs/${enc(id)}/room`), request, {
        headers: ifMatch(version),
      }),
    );
  }

  // ---- Design proposals (Phase 7)
  /** A blank proposal: the room as it is, nothing placed. A room holds at most 20 designs (409 past that). */
  createDesign(roomId: string, name: string): Promise<DesignSummary> {
    return this.call(this.http.post<DesignSummary>(this.url(`/rooms/${enc(roomId)}/designs`), { name }));
  }

  /** A copy of the design's scene under a new name; never the current state. */
  duplicateDesign(id: string, name: string): Promise<DesignSummary> {
    return this.call(this.http.post<DesignSummary>(this.url(`/designs/${enc(id)}/duplicate`), { name }));
  }

  /** Renames a design. With `version`, a rename racing another device fails with 412. */
  renameDesign(id: string, name: string, version?: string): Promise<DesignSummary> {
    return this.call(
      this.http.patch<DesignSummary>(
        this.url(`/designs/${enc(id)}`),
        { name },
        version ? { headers: ifMatch(version) } : {},
      ),
    );
  }

  /** Deletes a proposal and its render. The current state cannot be deleted (409). */
  deleteDesign(id: string): Promise<void> {
    return this.call(this.http.delete<void>(this.url(`/designs/${enc(id)}`)));
  }

  /**
   * Stores a render of the design as its thumbnail (and the room's cover). The server re-encodes it; this never
   * changes the design's version, so it cannot make the next autosave a conflict.
   */
  uploadDesignThumbnail(id: string, image: Blob): Promise<DesignSummary> {
    const form = new FormData();
    form.append('file', image, image.type === 'image/png' ? 'render.png' : 'render.webp');
    return this.call(this.http.put<DesignSummary>(this.url(`/designs/${enc(id)}/thumbnail`), form));
  }

  /** The project's recently used paint colours, most recent first (at most 16). */
  async saveRecentColours(projectId: string, colours: readonly string[]): Promise<string[]> {
    const response = await this.call(
      this.http.put<RecentColoursResponse>(this.url(`/projects/${enc(projectId)}/recent-colours`), {
        colours: [...colours],
      }),
    );
    return response.colours;
  }

  // ---- The house editor (Phase 14, PLAN section 20.7)
  /** The house's layout, every room placed on its floor, and its versions. 409 `not_a_house` for a Room project. */
  getHouse(projectId: string): Promise<HouseResponse> {
    return this.call(this.http.get<HouseResponse>(this.url(`/projects/${enc(projectId)}/house`)));
  }

  /** A version's outside finishes and every room's scene for it. */
  getHouseVersion(id: string): Promise<HouseVersionResponse> {
    return this.call(this.http.get<HouseVersionResponse>(this.url(`/house-versions/${enc(id)}`)));
  }

  /**
   * Everything the editor changed, in one transaction. A part read at an old version fails the whole save with 412;
   * the error's `stale` list names the parts (`layout`, `finishes:{id}`, `room:{id}`, `design:{id}`).
   */
  saveHouse(projectId: string, request: SaveHouseRequest): Promise<SaveHouseResponse> {
    return this.call(
      this.http.put<SaveHouseResponse>(this.url(`/projects/${enc(projectId)}/house`), request),
    );
  }

  /** A blank version, or a copy of `duplicateFromId`. A house holds at most 20 (409 past that). */
  createHouseVersion(
    projectId: string,
    name: string,
    duplicateFromId: string | null,
  ): Promise<HouseVersionSummary> {
    return this.call(
      this.http.post<HouseVersionSummary>(this.url(`/projects/${enc(projectId)}/house-versions`), {
        name,
        duplicateFromId,
      }),
    );
  }

  renameHouseVersion(id: string, name: string, version?: string): Promise<HouseVersionSummary> {
    return this.call(
      this.http.patch<HouseVersionSummary>(
        this.url(`/house-versions/${enc(id)}`),
        { name },
        version ? { headers: new HttpHeaders({ 'If-Match': `"${version}"` }) } : {},
      ),
    );
  }

  /** The current state can't be deleted (409 `current_state_version`). */
  deleteHouseVersion(id: string): Promise<void> {
    return this.call(this.http.delete<void>(this.url(`/house-versions/${enc(id)}`)));
  }

  uploadHouseVersionThumbnail(id: string, image: Blob): Promise<HouseVersionSummary> {
    const form = new FormData();
    form.append('file', image, image.type === 'image/png' ? 'render.png' : 'render.webp');
    return this.call(
      this.http.put<HouseVersionSummary>(this.url(`/house-versions/${enc(id)}/thumbnail`), form),
    );
  }

  // ---- Furniture catalogue (active items only)
  listCatalogue(query: CatalogueQuery = {}): Promise<PagedResponseOfCatalogueItemResponse> {
    return this.call(
      this.http.get<PagedResponseOfCatalogueItemResponse>(this.url('/catalogue/items'), {
        params: toParams(query),
      }),
    );
  }

  /** Every active item, page by page (the server caps a page at 100). */
  async listWholeCatalogue(): Promise<CatalogueItemResponse[]> {
    const items: CatalogueItemResponse[] = [];
    for (let page = 1; page <= 20; page++) {
      const result = await this.listCatalogue({ page, pageSize: 100 });
      items.push(...result.items);
      if (items.length >= result.totalCount || result.items.length === 0) break;
    }
    return items;
  }

  // ---- My items (ADR-129): the caller's favourites and recently added catalogue items
  getCatalogueLists(): Promise<CatalogueListsResponse> {
    return this.call(this.http.get<CatalogueListsResponse>(this.url('/account/catalogue-lists')));
  }

  /** Idempotent. 404 for an unknown or retired item; 409 at the favourites limit. */
  addFavourite(itemId: string): Promise<void> {
    return this.call(
      this.http.put<void>(this.url(`/account/catalogue-lists/favourites/${enc(itemId)}`), null),
    );
  }

  removeFavourite(itemId: string): Promise<void> {
    return this.call(this.http.delete<void>(this.url(`/account/catalogue-lists/favourites/${enc(itemId)}`)));
  }

  /** Moves the item to the top of the recent list (the server keeps the last 24). */
  touchRecent(itemId: string): Promise<void> {
    return this.call(this.http.put<void>(this.url(`/account/catalogue-lists/recent/${enc(itemId)}`), null));
  }

  /**
   * Uploads one photo with progress. Unsubscribing aborts the request. Errors are {@link ApiError}s; the
   * server re-encodes the image and strips its metadata, so the stored photo is not the file that was sent.
   */
  uploadPhoto(roomId: string, file: Blob, fileName: string): Observable<UploadEvent> {
    const form = new FormData();
    form.append('file', file, fileName);
    return new Observable<UploadEvent>((subscriber) => {
      const subscription = this.http
        .post<PhotoResponse>(this.url(`/rooms/${enc(roomId)}/photos`), form, {
          reportProgress: true,
          observe: 'events',
        })
        .pipe(
          map((event: HttpEvent<PhotoResponse>): UploadEvent | null => {
            if (event.type === HttpEventType.UploadProgress) {
              return { kind: 'progress', progress: event.total ? event.loaded / event.total : 0 };
            }
            if (event.type === HttpEventType.Response && event.body) {
              return { kind: 'done', photo: event.body };
            }
            return null;
          }),
          filter((event): event is UploadEvent => event !== null),
        )
        .subscribe({
          next: (event) => subscriber.next(event),
          error: (error: unknown) => subscriber.error(ApiError.from(error)),
          complete: () => subscriber.complete(),
        });
      return () => subscription.unsubscribe();
    });
  }

  /**
   * Media URLs are server-relative on local storage (`/media/...?exp=&sig=`) and absolute HTTPS SAS URLs on
   * Azure. The Android app needs the API origin in front of relative ones. Anything else is refused.
   */
  mediaUrl(path: string | null | undefined): string | null {
    if (!path) {
      return null;
    }
    if (path.startsWith('/media/')) {
      return apiUrl(this.config, path as `/${string}`);
    }
    return path.startsWith('https://') ? path : null;
  }

  private url(path: `/${string}`): string {
    return apiUrl(this.config, `/api/v1${path}`);
  }

  private async call<T>(request: Observable<T>): Promise<T> {
    try {
      return await firstValueFrom(request, { defaultValue: undefined as T });
    } catch (error) {
      throw ApiError.from(error);
    }
  }
}

function enc(id: string): string {
  return encodeURIComponent(id);
}

function ifMatch(version: string): HttpHeaders {
  return new HttpHeaders({ 'If-Match': `"${version}"` });
}
