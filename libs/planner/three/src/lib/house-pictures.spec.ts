import { Box3, PerspectiveCamera, Vector3 } from 'three';
import { AssetCache } from './assets';
import { fit } from './house-pictures';

describe('framing a house for a picture', () => {
  it.each([
    [new Vector3(1, 0.3, 1), 1.5],
    [new Vector3(-1, 2, 0.2), 1.5],
    [new Vector3(0.2, 0.4, -1), 0.7],
  ])('keeps every corner in view, and close, from %o', (direction, aspect) => {
    const box = new Box3(new Vector3(-5, 0, -4), new Vector3(9, 6, 3));
    const camera = new PerspectiveCamera(38, aspect, 0.05, 400);
    fit(camera, box, direction, 1);
    let widest = 0;
    for (const x of [box.min.x, box.max.x])
      for (const y of [box.min.y, box.max.y])
        for (const z of [box.min.z, box.max.z]) {
          const p = new Vector3(x, y, z).project(camera);
          widest = Math.max(widest, Math.abs(p.x), Math.abs(p.y));
        }
    expect(widest).toBeLessThanOrEqual(1.0001);
    expect(widest).toBeGreaterThan(0.95);
  });
});

describe('waiting for the assets', () => {
  it('waits for what the first ones ask for in turn, and past a failure', async () => {
    const seen: string[] = [];
    const later = (name: string, fails = false) =>
      new Promise((resolve, reject) =>
        setTimeout(() => {
          seen.push(name);
          if (fails) reject(new Error(name));
          else resolve(name);
        }, 5),
      );
    const cache = Object.create(AssetCache.prototype) as AssetCache;
    const models = new Map<string, Promise<unknown>>();
    const textures = new Map<string, Promise<unknown>>();
    Object.assign(cache, { models, textures });
    const first = later('model');
    models.set('a', first);
    textures.set('b', later('broken', true));
    void first.then(() => textures.set('c', later('its texture')));
    await cache.settled();
    expect(seen).toContain('its texture');
  });
});
