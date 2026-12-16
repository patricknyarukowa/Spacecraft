import { BackSide, BufferAttribute, Color, Mesh, MeshBasicMaterial, SphereGeometry } from 'three';
import type { LightingMode } from './lighting';

/** Radius in metres: well outside any room (rooms are at most 30 m across) and inside the cameras' 200 m far plane. */
export const BACKDROP_RADIUS = 80;

const COLOURS = {
  zenith: '#9fbfd9',
  horizon: '#e9eff2',
  ground: '#b9b2a2',
} as const;

/** Evening multiplies the day colours down to dusk. */
const TINT: Record<LightingMode, string> = { day: '#ffffff', evening: '#4a4038' };

/**
 * A soft sky-and-ground dome outside the room (ADR-123), seen through windows and open doors in the walkthrough.
 * Built from vertex colours on one sphere, so there is no texture to download, and unlit so it never changes the
 * room's lighting. The orbit view keeps the plain background, so it stays hidden there.
 */
export class Backdrop {
  readonly mesh: Mesh<SphereGeometry, MeshBasicMaterial>;

  constructor() {
    const geometry = new SphereGeometry(BACKDROP_RADIUS, 32, 16);
    const position = geometry.getAttribute('position');
    const colours = new Float32Array(position.count * 3);
    const zenith = new Color(COLOURS.zenith);
    const horizon = new Color(COLOURS.horizon);
    const ground = new Color(COLOURS.ground);
    const colour = new Color();
    for (let i = 0; i < position.count; i++) {
      const up = position.getY(i) / BACKDROP_RADIUS;
      if (up >= 0) colour.lerpColors(horizon, zenith, Math.min(1, up * 1.6));
      else colour.lerpColors(horizon, ground, Math.min(1, -up * 8));
      colour.toArray(colours, i * 3);
    }
    geometry.setAttribute('color', new BufferAttribute(colours, 3));
    this.mesh = new Mesh(
      geometry,
      new MeshBasicMaterial({ vertexColors: true, side: BackSide, depthWrite: false, fog: false }),
    );
    this.mesh.name = 'backdrop';
    this.mesh.renderOrder = -1;
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  /** Centres the dome on the room, at floor level. */
  centreOn(x: number, z: number): void {
    this.mesh.position.set(x, 0, z);
  }

  setMode(mode: LightingMode): void {
    this.mesh.material.color.set(TINT[mode]);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
