import { emptyScene, type HouseDocument, ROOF_MATERIALS } from '@spacecraft/planner/engine';
import type { CatalogueItemResponse } from '@spacecraft/shared/models';
import { type DifferenceRow, designDifferences } from './design-differences';
import { gardenDifferences } from './garden-differences';

/** One room's lines in a house comparison, or the outside of the house. */
export interface DifferenceGroup {
  readonly id: string;
  readonly title: string;
  /** Only the lines that differ; empty when the two versions are the same here. */
  readonly rows: readonly DifferenceRow[];
}

const ROOF_NAMES: Record<(typeof ROOF_MATERIALS)[number], string> = {
  'roof-tiles': 'clay tiles',
  'roof-metal': 'metal sheets',
  'roof-slate': 'slate',
  plain: 'plain',
};

/**
 * What differs between two versions of a house (PLAN sections 20.4, 21.5), grouped by room: the outside (its walls,
 * roof and garden) first, then each
 * room from the lowest floor up. Both versions share the structure, so the rooms are those of `a`; a room's lines are
 * the room comparison's ({@link designDifferences}), keeping only those that differ.
 */
export function houseDifferences(
  a: HouseDocument,
  b: HouseDocument,
  names: ReadonlyMap<string, CatalogueItemResponse>,
  /** Walls with a photo texture, by room id. */
  photoWalls: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
): DifferenceGroup[] {
  const roof = (d: HouseDocument) =>
    `${ROOF_NAMES[d.finishes.roof.materialId as keyof typeof ROOF_NAMES] ?? d.finishes.roof.materialId}, ${d.finishes.roof.colour.toUpperCase()}`;
  const outside: DifferenceRow[] = [
    {
      label: 'Outside walls',
      a: a.finishes.outsideWalls.colour.toUpperCase(),
      b: b.finishes.outsideWalls.colour.toUpperCase(),
      differs: a.finishes.outsideWalls.colour.toUpperCase() !== b.finishes.outsideWalls.colour.toUpperCase(),
    },
    { label: 'Roof', a: roof(a), b: roof(b), differs: roof(a) !== roof(b) },
    // The garden: what was added, removed, moved or changed (PLAN section 21.5).
    ...gardenDifferences(a.garden, b.garden, names),
  ];
  const floorName = new Map(a.layout.floors.map((f) => [f.level, f.name]));
  const rooms = [...a.rooms].sort((x, y) => x.floorLevel - y.floorLevel || x.name.localeCompare(y.name));
  const multiFloor = new Set(rooms.map((r) => r.floorLevel)).size > 1;
  return [
    { id: 'outside', title: 'Outside', rows: outside.filter((r) => r.differs) },
    ...rooms.map((room) => ({
      id: room.id,
      title: multiFloor
        ? `${room.name} (${floorName.get(room.floorLevel) ?? 'floor ' + room.floorLevel})`
        : room.name,
      rows: designDifferences(
        a.scenes[room.id] ?? emptyScene(),
        b.scenes[room.id] ?? emptyScene(),
        names,
        photoWalls.get(room.id),
      ).filter((r) => r.differs),
    })),
  ];
}
