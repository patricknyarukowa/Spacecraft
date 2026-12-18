import type { HouseGarden } from '@spacecraft/planner/engine';
import type { CatalogueItemResponse } from '@spacecraft/shared/models';
import type { DifferenceRow } from './design-differences';
import { FENCE_NAMES, PATH_NAMES, SURFACE_NAMES } from './outdoor-names';

/** One thing in the garden: what it is called, where it is, and the rest of it, as comparable keys. */
interface Thing {
  readonly id: string;
  readonly name: string;
  readonly place: string;
  readonly rest: string;
}

const key = (value: unknown): string => JSON.stringify(value);

function things(garden: HouseGarden, names: ReadonlyMap<string, CatalogueItemResponse>): Map<string, Thing> {
  const all: Thing[] = [
    ...garden.surfaces.map((g) => ({
      id: g.id,
      name: SURFACE_NAMES[g.material],
      place: key(g.outline),
      rest: key([g.material, g.raisedMm, g.edging]),
    })),
    ...garden.paths.map((g) => ({
      id: g.id,
      name: `${PATH_NAMES[g.material]} path`,
      place: key(g.points),
      rest: key([g.material, g.widthMm]),
    })),
    ...garden.fences.map((g) => ({
      id: g.id,
      name: FENCE_NAMES[g.style],
      place: key(g.points),
      rest: key([g.style, g.heightMm, g.colour.toUpperCase(), g.gates]),
    })),
    ...garden.pools.map((g) => ({
      id: g.id,
      name: g.kind === 'pond' ? 'Pond' : 'Pool',
      place: key([g.x, g.y, g.rotationDeg, g.outline]),
      rest: key([
        g.kind,
        g.shape,
        g.widthMm,
        g.lengthMm,
        g.depthMm,
        g.deepEndMm,
        g.surround,
        g.surroundMm,
        g.rimMm,
      ]),
    })),
    ...garden.items.map((i) => ({
      // Items and shapes have separate id spaces: keep them apart.
      id: `item/${i.id}`,
      name: i.label ?? names.get(i.catalogueItemId)?.name ?? 'Item',
      place: key([i.position, i.rotationDeg]),
      rest: key([i.catalogueItemId, i.dimensionsMm, i.variant ?? null, i.label ?? null, !!i.locked]),
    })),
  ];
  return new Map(all.map((t) => [t.id, t]));
}

/**
 * What differs between two versions' gardens (PLAN section 21.5), one line per kind of thing, by name: how many version
 * A has, and in B what was added, removed, moved or changed ("Pool: None, Added"; "Oak tree: 3, 3 removed"). Only
 * things that differ are listed; the plot and ground are shared by every version, so never differ.
 */
export function gardenDifferences(
  a: HouseGarden,
  b: HouseGarden,
  names: ReadonlyMap<string, CatalogueItemResponse>,
): DifferenceRow[] {
  const inA = things(a, names);
  const inB = things(b, names);
  const tally = new Map<
    string,
    { inA: number; added: number; removed: number; moved: number; changed: number }
  >();
  const of = (name: string) => {
    let t = tally.get(name);
    if (!t) {
      t = { inA: 0, added: 0, removed: 0, moved: 0, changed: 0 };
      tally.set(name, t);
    }
    return t;
  };
  for (const t of inA.values()) of(t.name).inA++;
  for (const [id, t] of inA) {
    const now = inB.get(id);
    if (!now) of(t.name).removed++;
    else if (now.rest !== t.rest) of(now.name).changed++;
    else if (now.place !== t.place) of(now.name).moved++;
  }
  for (const [id, t] of inB) if (!inA.has(id)) of(t.name).added++;

  const phrase = (n: number, word: string, alone: boolean) =>
    n === 1 && alone ? word : `${n} ${word.toLowerCase()}`;
  return [...tally.entries()]
    .filter(([, t]) => t.added + t.removed + t.moved + t.changed > 0)
    .sort(([x], [y]) => x.localeCompare(y))
    .map(([name, t]) => {
      const parts = (
        [
          [t.added, 'Added'],
          [t.removed, 'Removed'],
          [t.moved, 'Moved'],
          [t.changed, 'Changed'],
        ] as const
      ).filter(([n]) => n > 0);
      const alone = parts.length === 1;
      const said = parts.map(([n, word], i) => {
        const text = phrase(n, word, alone);
        return i === 0 ? text.charAt(0).toUpperCase() + text.slice(1) : text;
      });
      return { label: name, a: t.inA === 0 ? 'None' : String(t.inA), b: said.join(', '), differs: true };
    });
}
