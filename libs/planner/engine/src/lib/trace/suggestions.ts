import { area, pointInPolygon, type Point } from '../geometry/math';
import { draftProblems, TRACE_LIMITS, type PlanFrame, type TraceDraft, type TraceRoom } from './trace';

/**
 * Rooms Find rooms suggests (PLAN 22.1, ADR-155). Suggestions are ordinary traced rooms marked `suggested` until the
 * user keeps or deletes them; the rules here are pure, so the tracer, its tests and the server's checks agree.
 */

/** How much of the smaller of two outlines may be shared before a suggestion counts as covering a traced room. */
export const SUGGESTION_OVERLAP = 0.2;

export interface SuggestionMerge {
  readonly draft: TraceDraft;
  /** Suggestions added to the draft. */
  readonly added: number;
  /** Suggestions left out because they cover a traced room, can't be saved, or the room limit was reached. */
  readonly skipped: number;
}

/**
 * The draft with a run's suggestions in it: unchecked suggestions from an earlier run are replaced, rooms the user
 * traced or kept stay and win over any suggestion covering them, and each suggestion gets a fresh id and the next
 * free "Room N" name. Suggestions that wouldn't pass the draft's checks are left out.
 */
export function mergeSuggestions(
  draft: TraceDraft,
  suggestions: readonly TraceRoom[],
  frame: Pick<PlanFrame, 'widthPx' | 'heightPx'>,
): SuggestionMerge {
  const kept = draft.rooms.filter((r) => !r.suggested);
  const ids = new Set(kept.map((r) => r.id));
  const names = new Set(kept.map((r) => r.name.trim().toLowerCase()));
  const rooms: TraceRoom[] = [...kept];
  let added = 0;
  let skipped = 0;
  let nextId = 1;
  let nextName = kept.length + 1;
  for (const suggestion of suggestions) {
    if (
      rooms.length >= TRACE_LIMITS.maxRooms ||
      kept.some((r) => overlapShare(r.points, suggestion.points) > SUGGESTION_OVERLAP)
    ) {
      skipped++;
      continue;
    }
    while (ids.has(`s${nextId}`)) nextId++;
    while (names.has(`room ${nextName}`)) nextName++;
    const room: TraceRoom = {
      id: `s${nextId}`,
      name: `Room ${nextName}`,
      points: suggestion.points.map((p) => ({ x: p.x, y: p.y })),
      openings: suggestion.openings.slice(0, TRACE_LIMITS.maxOpeningsPerRoom).map((o) => ({ ...o })),
      suggested: true,
    };
    if (draftProblems({ schemaVersion: draft.schemaVersion, rooms: [room] }, frame).length > 0) {
      skipped++;
      continue;
    }
    ids.add(room.id);
    names.add(room.name.toLowerCase());
    rooms.push(room);
    added++;
  }
  return { draft: { ...draft, rooms }, added, skipped };
}

/** The draft with one suggestion kept: it becomes an ordinary traced room. */
export function keepSuggestion(draft: TraceDraft, id: string): TraceDraft {
  return { ...draft, rooms: draft.rooms.map((r) => (r.id === id && r.suggested ? withoutMark(r) : r)) };
}

/** The draft with every suggestion kept. */
export function keepAllSuggestions(draft: TraceDraft): TraceDraft {
  return { ...draft, rooms: draft.rooms.map((r) => (r.suggested ? withoutMark(r) : r)) };
}

/** The draft without its unchecked suggestions. */
export function removeSuggestions(draft: TraceDraft): TraceDraft {
  return { ...draft, rooms: draft.rooms.filter((r) => !r.suggested) };
}

/** The rooms still waiting to be kept or deleted. */
export function uncheckedSuggestions(draft: TraceDraft): TraceRoom[] {
  return draft.rooms.filter((r) => r.suggested === true);
}

/**
 * The share of the smaller outline that lies inside the other, from 0 to 1, measured on a grid over the boxes'
 * overlap (exact enough to tell a room covered from rooms that only share a wall).
 */
export function overlapShare(a: readonly Point[], b: readonly Point[], steps = 32): number {
  if (a.length < 3 || b.length < 3) return 0;
  const box = (ps: readonly Point[]) => ({
    minX: Math.min(...ps.map((p) => p.x)),
    maxX: Math.max(...ps.map((p) => p.x)),
    minY: Math.min(...ps.map((p) => p.y)),
    maxY: Math.max(...ps.map((p) => p.y)),
  });
  const ba = box(a);
  const bb = box(b);
  const minX = Math.max(ba.minX, bb.minX);
  const maxX = Math.min(ba.maxX, bb.maxX);
  const minY = Math.max(ba.minY, bb.minY);
  const maxY = Math.min(ba.maxY, bb.maxY);
  const smaller = Math.min(area(a), area(b));
  if (maxX <= minX || maxY <= minY || smaller <= 0) return 0;
  const dx = (maxX - minX) / steps;
  const dy = (maxY - minY) / steps;
  let inside = 0;
  for (let i = 0; i < steps; i++) {
    for (let j = 0; j < steps; j++) {
      const p = { x: minX + (i + 0.5) * dx, y: minY + (j + 0.5) * dy };
      if (pointInPolygon(p, a) && pointInPolygon(p, b)) inside++;
    }
  }
  return Math.min(1, (inside * dx * dy) / smaller);
}

function withoutMark(room: TraceRoom): TraceRoom {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { suggested, ...rest } = room;
  return rest;
}
