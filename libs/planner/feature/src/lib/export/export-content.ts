import {
  DEFAULT_HOUSE_FINISHES,
  EMPTY_GARDEN,
  HOUSE_LIMITS,
  type HouseDocument,
  type LengthUnits,
  planSheet,
  scheduleSheets,
  type Sheet,
  type SheetOptions,
  sitePlanSheet,
  standoutRooms,
} from '@spacecraft/planner/engine';
import type {
  CatalogueItemResponse,
  RoomGeometry,
  SceneDocument,
  SceneItem,
} from '@spacecraft/shared/models';

type PictureView = import('@spacecraft/planner/three').PictureView;
type FurnitureLookup = import('@spacecraft/planner/three').FurnitureLookup;

export const EXPORT_FORMATS = ['pdf', 'word', 'images'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** What is being exported: the version as it is on screen, saved or not. */
export interface ExportSource {
  readonly kind: 'house' | 'room';
  readonly projectName: string;
  readonly versionName: string;
  readonly house: HouseDocument;
  readonly units: LengthUnits;
  readonly lookup: FurnitureLookup;
  readonly itemName: (item: SceneItem) => string;
  readonly wallTextureUrls: ReadonlyMap<string, ReadonlyMap<string, string>>;
}

export type ExportGroup = 'Outside' | 'Inside' | 'Plans';

/** Something the user can tick: a 3D picture or a drawing. */
export interface ExportPart {
  readonly id: string;
  readonly group: ExportGroup;
  readonly name: string;
  /** Ticked when the export opens. */
  readonly chosen: boolean;
  readonly draws:
    | { readonly kind: 'picture'; readonly view: PictureView }
    | { readonly kind: 'plan'; readonly level: number }
    | { readonly kind: 'site' };
}

/**
 * Everything an export can hold, in the order it is shown (PLAN section 27): the house from outside, each floor opened
 * up from above, the rooms with the standout ones ticked, then the drawings.
 */
export function exportParts(source: Pick<ExportSource, 'house' | 'kind'>): ExportPart[] {
  const { house, kind } = source;
  if (kind === 'room') {
    const [room] = house.rooms;
    return [
      picture('floor:0', 'Inside', 'The whole room from above', { kind: 'floor', level: 0 }),
      picture(`room:${room.id}`, 'Inside', 'Standing in the room', { kind: 'room', roomId: room.id }),
      { id: 'plan:0', group: 'Plans', name: 'Floor plan', chosen: true, draws: { kind: 'plan', level: 0 } },
    ];
  }
  const floors = [...house.layout.floors]
    .sort((a, b) => a.level - b.level)
    .filter((f) => house.rooms.some((r) => r.floorLevel === f.level));
  const standout = standoutRooms(house);
  const rest = house.rooms.filter((r) => !standout.includes(r));
  return [
    picture('outside:front', 'Outside', 'From the front', { kind: 'outside', from: 'front' }),
    picture('outside:back', 'Outside', 'From the back', { kind: 'outside', from: 'back' }),
    ...floors.map((f) =>
      picture(`floor:${f.level}`, 'Inside', `${f.name} from above`, { kind: 'floor', level: f.level }),
    ),
    ...standout.map((r) => picture(`room:${r.id}`, 'Inside', r.name, { kind: 'room', roomId: r.id })),
    ...rest.map((r) => picture(`room:${r.id}`, 'Inside', r.name, { kind: 'room', roomId: r.id }, false)),
    ...floors.map((f): ExportPart => ({
      id: `plan:${f.level}`,
      group: 'Plans',
      name: `${f.name} plan`,
      chosen: true,
      draws: { kind: 'plan', level: f.level },
    })),
    ...(house.layout.plot
      ? [
          {
            id: 'site',
            group: 'Plans',
            name: 'Site plan',
            chosen: true,
            draws: { kind: 'site' },
          } as ExportPart,
        ]
      : []),
  ];
}

const picture = (
  id: string,
  group: ExportGroup,
  name: string,
  view: PictureView,
  chosen = true,
): ExportPart => ({ id, group, name, chosen, draws: { kind: 'picture', view } });

/** The drawings among the chosen parts, numbered together. */
export function exportSheets(
  source: ExportSource,
  parts: readonly ExportPart[],
  options: Pick<SheetOptions, 'paper' | 'showFurniture' | 'date'>,
): { part: ExportPart; sheet: Sheet }[] {
  const plans = parts.filter((p) => p.draws.kind !== 'picture');
  return plans.flatMap((part, i) => {
    const all: SheetOptions = {
      ...options,
      units: source.units,
      projectName: source.projectName,
      versionName: source.versionName,
      itemName: source.itemName,
      sheetNumber: i + 1,
      sheetCount: plans.length,
    };
    const sheet =
      part.draws.kind === 'plan'
        ? planSheet(source.house, part.draws.level, all)
        : sitePlanSheet(source.house, all);
    return sheet ? [{ part, sheet }] : [];
  });
}

export const exportSchedule = (source: ExportSource): Sheet[] => scheduleSheets(source.house, source.units);

/** The date as the reader writes it: "25 December 2026". */
export const exportDate = (now = new Date()): string =>
  now.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

/** Where each catalogue item's model is, and its colours. */
export function furnitureLookup(
  catalogue: ReadonlyMap<string, CatalogueItemResponse>,
  resolve: (path: string) => string | null,
): FurnitureLookup {
  return (id) => {
    const item = catalogue.get(id);
    return item
      ? {
          modelUrl: item.modelUrl ? resolve(item.modelUrl) : null,
          variants: new Map(item.variants.map((v) => [v.name, v.colourHex])),
        }
      : undefined;
  };
}

/** A room that belongs to no house, as a house of one room on one floor. */
export function houseOfOneRoom(
  id: string,
  name: string,
  geometry: RoomGeometry,
  scene: SceneDocument,
): HouseDocument {
  return {
    layout: {
      schemaVersion: 2,
      floors: [{ level: 0, name: 'Floor', heightMm: geometry.ceilingHeightMm + HOUSE_LIMITS.slabMm }],
      stairs: [],
      roofs: [],
      plot: null,
    },
    rooms: [{ id, name, floorLevel: 0, x: 0, y: 0, rotationDeg: 0, geometry }],
    scenes: { [id]: scene },
    finishes: DEFAULT_HOUSE_FINISHES,
    garden: EMPTY_GARDEN,
  };
}
