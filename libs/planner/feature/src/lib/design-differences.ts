import { FLOOR_MATERIALS } from '@spacecraft/planner/engine';
import type { CatalogueItemResponse, SceneDocument, WallFinish } from '@spacecraft/shared/models';

/** One line of a design comparison: what each design has, and whether they differ. */
export interface DifferenceRow {
  readonly label: string;
  readonly a: string;
  readonly b: string;
  readonly differs: boolean;
}

const SHEEN: Record<string, string> = { matte: 'matte', satin: 'satin', gloss: 'gloss' };

function finish(f: WallFinish): string {
  return f.kind === 'photo' ? 'photo of the wall' : `${f.colour.toUpperCase()} ${SHEEN[f.sheen] ?? f.sheen}`;
}

function walls(scene: SceneDocument): string {
  const own = Object.keys(scene.finishes.walls).length;
  const base = finish(scene.finishes.wallDefault);
  return own === 0 ? base : `${base}, ${own} ${own === 1 ? 'wall' : 'walls'} different`;
}

function furniture(scene: SceneDocument, names: ReadonlyMap<string, CatalogueItemResponse>): string {
  const count = scene.items.length;
  if (count === 0) return 'None';
  const counts = new Map<string, number>();
  for (const item of scene.items) {
    const name = names.get(item.catalogueItemId)?.name ?? 'Item';
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const top = [...counts]
    .sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))
    .slice(0, 3)
    .map(([name, n]) => (n > 1 ? `${n} × ${name.toLowerCase()}` : name.toLowerCase()));
  const rest = counts.size > 3 ? ', …' : '';
  return `${count} ${count === 1 ? 'item' : 'items'}: ${top.join(', ')}${rest}`;
}

/** The furniture as a comparable multiset: catalogue item, variant and size, ignoring placement and ids. */
function furnitureKey(scene: SceneDocument): string {
  return scene.items
    .map(
      (i) =>
        `${i.catalogueItemId}|${i.variant ?? ''}|${i.dimensionsMm.w}x${i.dimensionsMm.d}x${i.dimensionsMm.h}`,
    )
    .sort()
    .join(',');
}

function layoutKey(scene: SceneDocument): string {
  return scene.items
    .map(
      (i) =>
        `${i.catalogueItemId}@${i.position.x},${i.position.y},${i.position.elevationMm},${i.rotationDeg}`,
    )
    .sort()
    .join(',');
}

/**
 * What two designs of a room have, line by line (furniture, layout, walls, floor, ceiling, light), with the lines
 * that differ marked. `names` maps catalogue ids to items (both designs' placed items).
 */
export function designDifferences(
  a: SceneDocument,
  b: SceneDocument,
  names: ReadonlyMap<string, CatalogueItemResponse>,
): DifferenceRow[] {
  const floor = (s: SceneDocument) => {
    const material = FLOOR_MATERIALS.find((m) => m.id === s.finishes.floor.materialId)?.name ?? 'Plain';
    return s.finishes.floor.rotationDeg ? `${material}, turned ${s.finishes.floor.rotationDeg}°` : material;
  };
  const row = (label: string, of: (s: SceneDocument) => string, key: (s: SceneDocument) => string = of) => ({
    label,
    a: of(a),
    b: of(b),
    differs: key(a) !== key(b),
  });
  const sameFurniture = furnitureKey(a) === furnitureKey(b);
  return [
    row('Furniture', (s) => furniture(s, names), furnitureKey),
    {
      label: 'Layout',
      a: sameFurniture ? (layoutKey(a) === layoutKey(b) ? 'Same' : 'Moved') : '—',
      b: sameFurniture ? (layoutKey(a) === layoutKey(b) ? 'Same' : 'Moved') : '—',
      // Only meaningful when both have the same pieces; otherwise the furniture line already differs.
      differs: sameFurniture && layoutKey(a) !== layoutKey(b),
    },
    row('Walls', walls, (s) => JSON.stringify([s.finishes.wallDefault, s.finishes.walls])),
    row('Floor', floor),
    row('Ceiling', (s) => s.finishes.ceiling.colour.toUpperCase()),
    row('Light', (s) => (s.lighting.mode === 'evening' ? 'Evening' : 'Day')),
  ];
}
