import { stairArrow, stairPlan } from './stairs';
import type { HouseStair } from './types';

const stair = (rotationDeg: number): HouseStair => ({
  id: 's1',
  type: 'straight',
  level: 0,
  x: 1000,
  y: 2000,
  rotationDeg,
  widthMm: 900,
  turn: 'right',
  colour: '#b08d57',
  handrails: 'both',
});

describe('stairArrow', () => {
  it('points the way up, and the other way when the stair is turned right round', () => {
    const up = (deg: number) => {
      const plan = stairPlan(stair(deg), 2800);
      const { line, head } = stairArrow(plan, 300);
      expect(line).toHaveLength(plan.treads.length);
      expect(head).toHaveLength(3);
      const from = line[0];
      const length = Math.hypot(head[0].x - from.x, head[0].y - from.y);
      return { x: (head[0].x - from.x) / length, y: (head[0].y - from.y) / length };
    };
    const a = up(0);
    const b = up(180);
    expect(b.x).toBeCloseTo(-a.x, 5);
    expect(b.y).toBeCloseTo(-a.y, 5);
  });
});
