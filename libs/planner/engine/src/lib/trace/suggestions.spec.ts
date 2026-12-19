import { describe, expect, it } from 'vitest';
import type { Point } from '../geometry/math';
import {
  keepAllSuggestions,
  keepSuggestion,
  mergeSuggestions,
  overlapShare,
  removeSuggestions,
  uncheckedSuggestions,
} from './suggestions';
import { draftProblems, emptyDraft, TRACE_LIMITS, type TraceDraft, type TraceRoom } from './trace';

const frame = { widthPx: 1000, heightPx: 800 };

function box(x: number, y: number, w: number, h: number): Point[] {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
}

function room(id: string, name: string, points: Point[], suggested?: boolean): TraceRoom {
  return { id, name, points, openings: [], ...(suggested === undefined ? {} : { suggested }) };
}

function draft(...rooms: TraceRoom[]): TraceDraft {
  return { ...emptyDraft(), rooms };
}

describe('Find rooms suggestions (PLAN 22.1, ADR-155)', () => {
  it('adds suggestions marked, with fresh ids and the next Room N names', () => {
    const traced = draft(room('r1', 'Kitchen', box(0, 0, 100, 100)));
    const found = [
      {
        ...room('s1', 'Room 1', box(200, 0, 100, 100)),
        openings: [{ wallIndex: 0, type: 'door' as const, from: 0.2, to: 0.5 }],
      },
      room('s2', 'Room 2', box(400, 0, 100, 100)),
    ];

    const merged = mergeSuggestions(traced, found, frame);

    expect(merged.added).toBe(2);
    expect(merged.skipped).toBe(0);
    expect(merged.draft.rooms.map((r) => [r.id, r.name, r.suggested ?? false])).toEqual([
      ['r1', 'Kitchen', false],
      ['s1', 'Room 2', true],
      ['s2', 'Room 3', true],
    ]);
    expect(merged.draft.rooms[1].openings).toEqual([{ wallIndex: 0, type: 'door', from: 0.2, to: 0.5 }]);
    expect(draftProblems(merged.draft, frame)).toEqual([]);
  });

  it('leaves out a suggestion covering a traced room, but not one that only shares a wall', () => {
    const traced = draft(room('r1', 'Kitchen', box(100, 100, 200, 200)));
    const found = [
      room('a', 'x', box(120, 120, 200, 200)), // most of the kitchen
      room('b', 'x', box(0, 0, 600, 600)), // the whole house round it
      room('c', 'x', box(300, 100, 200, 200)), // next door, sharing the kitchen's wall
    ];

    const merged = mergeSuggestions(traced, found, frame);

    expect(merged.added).toBe(1);
    expect(merged.skipped).toBe(2);
    expect(merged.draft.rooms.map((r) => r.id)).toEqual(['r1', 's1']);
    expect(merged.draft.rooms[1].points).toEqual(box(300, 100, 200, 200));
  });

  it('replaces unchecked suggestions from an earlier run and keeps the kept ones', () => {
    const first = mergeSuggestions(
      draft(),
      [room('a', 'x', box(0, 0, 100, 100)), room('b', 'x', box(200, 0, 100, 100))],
      frame,
    );
    const oneKept = keepSuggestion(first.draft, 's1');

    const second = mergeSuggestions(
      oneKept,
      [room('a', 'x', box(0, 0, 100, 100)), room('c', 'x', box(400, 0, 100, 100))],
      frame,
    );

    // s1 was kept, so the same room found again is covered by it; s2 was unchecked and is gone.
    expect(second.draft.rooms.map((r) => [r.id, r.name, r.suggested ?? false])).toEqual([
      ['s1', 'Room 1', false],
      ['s2', 'Room 2', true],
    ]);
    expect(second.draft.rooms[1].points).toEqual(box(400, 0, 100, 100));
  });

  it('skips ids and names already in use', () => {
    const traced = draft(room('s1', 'Room 2', box(0, 0, 50, 50)));

    const merged = mergeSuggestions(traced, [room('x', 'x', box(100, 0, 50, 50))], frame);

    expect(merged.draft.rooms[1]).toMatchObject({ id: 's2', name: 'Room 3' });
  });

  it('never goes past the room limit, and drops suggestions the draft checks refuse', () => {
    const many = Array.from({ length: TRACE_LIMITS.maxRooms + 5 }, (_, i) =>
      room(`a${i}`, 'x', box((i % 10) * 90, Math.floor(i / 10) * 90, 80, 80)),
    );
    const offImage = room('z', 'x', box(950, 750, 100, 100));
    const badOpening = {
      ...room('y', 'x', box(0, 700, 50, 50)),
      openings: [{ wallIndex: 9, type: 'door' as const, from: 0, to: 0.5 }],
    };

    const merged = mergeSuggestions(draft(), [offImage, badOpening, ...many], frame);

    expect(merged.draft.rooms).toHaveLength(TRACE_LIMITS.maxRooms);
    expect(merged.skipped).toBe(2 + 5);
    expect(draftProblems(merged.draft, frame)).toEqual([]);
  });

  it('keeps one, keeps all, removes the rest, and lists what is unchecked', () => {
    const merged = mergeSuggestions(
      draft(room('r1', 'Hall', box(0, 0, 50, 50))),
      [
        room('a', 'x', box(100, 0, 50, 50)),
        room('b', 'x', box(200, 0, 50, 50)),
        room('c', 'x', box(300, 0, 50, 50)),
      ],
      frame,
    ).draft;
    expect(uncheckedSuggestions(merged).map((r) => r.id)).toEqual(['s1', 's2', 's3']);

    const one = keepSuggestion(merged, 's2');
    expect(uncheckedSuggestions(one).map((r) => r.id)).toEqual(['s1', 's3']);
    expect('suggested' in one.rooms[2]).toBe(false);
    expect(keepSuggestion(one, 'r1')).toEqual(one);

    expect(removeSuggestions(one).rooms.map((r) => r.id)).toEqual(['r1', 's2']);
    const all = keepAllSuggestions(one);
    expect(uncheckedSuggestions(all)).toEqual([]);
    expect(all.rooms).toHaveLength(4);
  });

  it('measures how much of the smaller outline is shared', () => {
    expect(overlapShare(box(0, 0, 100, 100), box(0, 0, 100, 100))).toBeCloseTo(1, 2);
    expect(overlapShare(box(0, 0, 100, 100), box(50, 0, 100, 100))).toBeCloseTo(0.5, 2);
    expect(overlapShare(box(0, 0, 100, 100), box(100, 0, 100, 100))).toBe(0);
    expect(overlapShare(box(0, 0, 400, 400), box(100, 100, 50, 50))).toBeCloseTo(1, 2);
    expect(overlapShare([], box(0, 0, 1, 1))).toBe(0);
  });

  it('refuses a suggested mark that is not a boolean', () => {
    const bad = draft({ ...room('r1', 'Hall', box(0, 0, 50, 50)), suggested: 'yes' as unknown as boolean });
    expect(draftProblems(bad, frame)).toContain('Room 1 has a bad suggested mark.');
  });
});
