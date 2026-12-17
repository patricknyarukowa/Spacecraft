import { Color, PerspectiveCamera, Scene, type Mesh, type WebGLRenderer } from 'three';
import { GROUND_GRID, MOON_DIRECTION, SKY_COLOURS, STAR_COUNT, Sky, starField } from './sky';

const renderBefore = (object: Mesh | Sky['stars'], camera: PerspectiveCamera): void =>
  object.onBeforeRender(
    null as unknown as WebGLRenderer,
    new Scene(),
    camera,
    object.geometry,
    object.material as never,
    null as never,
  );

describe('Sky', () => {
  it('is a blue sky by day, paler at the horizon, with no stars or moon', () => {
    const sky = new Sky();
    const zenith: Color = sky.dome.material.uniforms['zenith'].value;
    const horizon: Color = sky.dome.material.uniforms['horizon'].value;
    expect(zenith.b).toBeGreaterThan(zenith.r + 0.3);
    expect(horizon.r + horizon.g + horizon.b).toBeGreaterThan(zenith.r + zenith.g + zenith.b);
    expect(sky.stars.visible).toBe(false);
    expect(sky.moon.visible).toBe(false);
    expect(sky.current).toBe('day');
  });

  it('turns to a dark night sky with stars and the moon in the evening, and back', () => {
    const sky = new Sky();
    sky.setMode('evening');
    const zenith: Color = sky.dome.material.uniforms['zenith'].value;
    expect(zenith.getHexString()).toBe(SKY_COLOURS.evening.zenith.slice(1));
    expect(zenith.r + zenith.g + zenith.b).toBeLessThan(0.2);
    expect(sky.stars.visible).toBe(true);
    expect(sky.moon.visible).toBe(true);
    expect(sky.ground.material.uniforms['ground'].value.getHexString()).toBe(
      SKY_COLOURS.evening.ground.slice(1),
    );

    sky.setMode('day');
    expect(sky.stars.visible).toBe(false);
    expect(sky.ground.material.uniforms['ground'].value.getHexString()).toBe(SKY_COLOURS.day.ground.slice(1));
  });

  it('follows whichever camera draws it, just inside its far plane, with the ground under the floor', () => {
    const sky = new Sky();
    const camera = new PerspectiveCamera(50, 1, 0.05, 60);
    camera.position.set(12, 9, -4);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);

    renderBefore(sky.dome, camera);
    expect(sky.dome.position.toArray()).toEqual([12, 9, -4]);
    expect(sky.dome.scale.x).toBeLessThan(60);
    expect(sky.dome.scale.x).toBeGreaterThan(50);

    renderBefore(sky.ground, camera);
    expect(sky.ground.position.x).toBe(12);
    expect(sky.ground.position.z).toBe(-4);
    expect(sky.ground.position.y).toBeLessThan(0);
    expect(sky.ground.position.y).toBeGreaterThan(-0.05);

    renderBefore(sky.moon, camera);
    const fromCamera = sky.moon.position.clone().sub(camera.position).normalize();
    expect(fromCamera.dot(MOON_DIRECTION)).toBeCloseTo(1, 5);
    expect(sky.moon.position.distanceTo(camera.position)).toBeLessThan(60);
  });

  it('draws a grid of half-metre squares on the ground, from shaders, with nothing to download', () => {
    const sky = new Sky();
    expect(sky.ground.material.uniforms['minor'].value).toBe(GROUND_GRID.minor);
    expect(GROUND_GRID.minor).toBe(0.5);
    expect(sky.ground.material.fragmentShader).toContain('fwidth');
    for (const object of [sky.dome, sky.ground, sky.moon]) {
      expect(Object.values(object.material.uniforms ?? {}).some((u) => u.value?.isTexture)).toBe(false);
    }
  });

  it('places the same stars every time, all above the horizon', () => {
    const a = starField();
    const b = starField();
    expect(a.positions).toEqual(b.positions);
    expect(a.positions.length).toBe(STAR_COUNT * 3);
    for (let i = 0; i < STAR_COUNT; i++) {
      const [x, y, z] = [a.positions[i * 3], a.positions[i * 3 + 1], a.positions[i * 3 + 2]];
      expect(y).toBeGreaterThan(0.05);
      expect(Math.hypot(x, y, z)).toBeCloseTo(1, 5);
    }
  });

  it('frees its GPU resources', () => {
    const sky = new Sky();
    const spies = [sky.dome, sky.ground, sky.moon, sky.stars].flatMap((o) => [
      vi.spyOn(o.geometry, 'dispose'),
      vi.spyOn(o.material, 'dispose'),
    ]);
    sky.dispose();
    for (const spy of spies) expect(spy).toHaveBeenCalled();
  });
});
