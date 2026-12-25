import {
  BackSide,
  BufferAttribute,
  BufferGeometry,
  type Camera,
  Color,
  DoubleSide,
  Group,
  Mesh,
  NotEqualStencilFunc,
  PlaneGeometry,
  Points,
  PointsMaterial,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
} from 'three';
import type { LightingMode } from './lighting';

/**
 * The colours of the world around the room (ADR-135). Day: a blue sky paling to the horizon over a light ground.
 * Evening: a night sky, deep blue overhead, over a dark ground. The ground fades into the horizon colour, so the
 * two meet without a seam.
 */
export const SKY_COLOURS: Record<
  LightingMode,
  { readonly zenith: string; readonly horizon: string; readonly ground: string; readonly line: string }
> = {
  day: { zenith: '#3f86d6', horizon: '#dceaf5', ground: '#f4f3ef', line: '#d2cfc8' },
  evening: { zenith: '#050a1c', horizon: '#1c2846', ground: '#2a2f3a', line: '#3c4352' },
};

/** Ground grid: fine squares, with a stronger line every few (metres). */
export const GROUND_GRID = { minor: 0.5, major: 2 } as const;

/** How many stars, and the direction of the moon (up and towards the south-east of the plan). */
export const STAR_COUNT = 900;
/** Ahead of the room's opening view (FRAME_DIRECTION looks the other way), a little left, about 21 degrees up. */
export const MOON_DIRECTION = new Vector3(-0.35, 0.34, -0.8).normalize();

/** Of the camera's far plane: the dome sits just inside it, whatever the camera. */
const REACH = 0.92;
/** What a pool's opening writes to the stencil buffer, so the ground leaves it alone. */
export const POOL_STENCIL = 1;

/** The ground sits a little below the floor, so the floor always wins. */
const GROUND_Y = -0.02;

/**
 * Keeps `object` centred on the camera that is about to draw it (and scaled to just inside that camera's far
 * plane), so the sky looks infinitely far away from the planner, walkthrough, compare and export cameras alike.
 * three.js calls this before it reads the object's world matrix, so the move counts for this frame.
 */
function followCamera(object: Mesh | Points, keepHeight: boolean): void {
  object.onBeforeRender = (_renderer, _scene, camera: Camera) => {
    const far = (camera as Camera & { far?: number }).far ?? 200;
    const position = camera.getWorldPosition(new Vector3());
    object.position.set(position.x, keepHeight ? object.position.y : position.y, position.z);
    object.scale.setScalar(far * REACH);
    object.updateMatrixWorld(true);
  };
}

const SKY_VERTEX = /* glsl */ `
  varying vec3 vDirection;
  void main() {
    vDirection = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_FRAGMENT = /* glsl */ `
  uniform vec3 zenith;
  uniform vec3 horizon;
  varying vec3 vDirection;
  void main() {
    float up = max(normalize(vDirection).y, 0.0);
    gl_FragColor = vec4(mix(horizon, zenith, pow(up, 0.55)), 1.0);
    #include <colorspace_fragment>
  }
`;

const GROUND_VERTEX = /* glsl */ `
  varying vec3 vWorld;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

// Anti-aliased grid lines from screen-space derivatives, faded out where they would shimmer and with distance.
const GROUND_FRAGMENT = /* glsl */ `
  uniform vec3 ground;
  uniform vec3 line;
  uniform vec3 horizon;
  uniform float minor;
  uniform float major;
  uniform float fadeEnd;
  varying vec3 vWorld;

  float gridLine(vec2 coord) {
    vec2 width = fwidth(coord);
    vec2 g = abs(fract(coord - 0.5) - 0.5) / max(width, vec2(1e-4));
    float l = 1.0 - min(min(g.x, g.y), 1.0);
    // Lines closer together than about two pixels would shimmer: let them go.
    return l * (1.0 - smoothstep(0.25, 0.5, max(width.x, width.y)));
  }

  void main() {
    // Faint, like pencil on paper: the room is what stands out.
    float lines = max(gridLine(vWorld.xz / minor) * 0.35, gridLine(vWorld.xz / major) * 0.6);
    vec3 colour = mix(ground, line, lines);
    float distance = length(vWorld.xz - cameraPosition.xz);
    colour = mix(colour, horizon, smoothstep(fadeEnd * 0.25, fadeEnd, distance));
    gl_FragColor = vec4(colour, 1.0);
    #include <colorspace_fragment>
  }
`;

// A round, faintly mottled moon with a soft glow around it, drawn on one camera-facing square.
const MOON_FRAGMENT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    float disc = 1.0 - smoothstep(0.32, 0.34, r);
    float shade = 0.9 + 0.1 * smoothstep(0.0, 0.34, length(p - vec2(-0.08, 0.06)));
    float spots = 1.0 - 0.12 * (1.0 - smoothstep(0.05, 0.08, length(p - vec2(0.1, -0.08))))
                      - 0.08 * (1.0 - smoothstep(0.04, 0.07, length(p - vec2(-0.12, 0.12))));
    vec3 moon = vec3(0.96, 0.94, 0.86) * shade * spots;
    float glow = (1.0 - smoothstep(0.3, 1.0, r)) * 0.35;
    gl_FragColor = vec4(moon * disc + vec3(0.75, 0.8, 0.95) * glow * (1.0 - disc), max(disc, glow));
    #include <colorspace_fragment>
  }
`;

const MOON_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

/** A seeded random sequence (mulberry32), so the stars are the same on every visit and in every picture. */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Star directions on the upper half of a unit sphere, thinning towards the horizon, with a brightness each. */
export function starField(count = STAR_COUNT, seed = 7): { positions: Float32Array; colours: Float32Array } {
  const next = random(seed);
  const positions = new Float32Array(count * 3);
  const colours = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    // Uniform on the hemisphere, then lifted a little off the horizon haze.
    const y = 0.06 + 0.94 * next();
    const angle = next() * Math.PI * 2;
    const ring = Math.sqrt(1 - y * y);
    positions.set([Math.cos(angle) * ring, y, Math.sin(angle) * ring], i * 3);
    const brightness = 0.35 + 0.65 * next() ** 2;
    // A few warm and cool stars among the white ones.
    const tint = next();
    const [r, g, b] = tint < 0.1 ? [1, 0.86, 0.72] : tint < 0.2 ? [0.78, 0.86, 1] : [1, 1, 1];
    colours.set([r * brightness, g * brightness, b * brightness], i * 3);
  }
  return { positions, colours };
}

/**
 * The world outside the room (ADR-135, replacing ADR-123's walkthrough backdrop): a sky dome, a ground with a fine
 * grid of squares, and at night stars and a moon. Everything is drawn from shaders and generated points, so there
 * is no texture to download, and it is unlit, so it never changes the room's lighting. Every camera sees it: the
 * planner's orbit and walkthrough, the compare view, exported pictures and thumbnails.
 */
export class Sky {
  readonly group = new Group();
  readonly dome: Mesh<SphereGeometry, ShaderMaterial>;
  readonly ground: Mesh<PlaneGeometry, ShaderMaterial>;
  readonly stars: Points<BufferGeometry, PointsMaterial>;
  readonly moon: Mesh<PlaneGeometry, ShaderMaterial>;
  private mode: LightingMode = 'day';
  private groundY = GROUND_Y;

  constructor() {
    this.group.name = 'sky';
    const colours = SKY_COLOURS.day;

    this.dome = new Mesh(
      new SphereGeometry(1, 32, 16),
      new ShaderMaterial({
        name: 'sky-dome',
        uniforms: {
          zenith: { value: new Color(colours.zenith) },
          horizon: { value: new Color(colours.horizon) },
        },
        vertexShader: SKY_VERTEX,
        fragmentShader: SKY_FRAGMENT,
        side: BackSide,
        depthWrite: false,
        fog: false,
      }),
    );
    this.dome.name = 'sky-dome';
    this.dome.renderOrder = -3;
    this.dome.frustumCulled = false;
    followCamera(this.dome, false);

    const field = starField();
    const starGeometry = new BufferGeometry();
    starGeometry.setAttribute('position', new BufferAttribute(field.positions, 3));
    starGeometry.setAttribute('color', new BufferAttribute(field.colours, 3));
    this.stars = new Points(
      starGeometry,
      new PointsMaterial({
        size: 2,
        sizeAttenuation: false,
        vertexColors: true,
        depthWrite: false,
        fog: false,
      }),
    );
    this.stars.name = 'sky-stars';
    this.stars.renderOrder = -2;
    this.stars.frustumCulled = false;
    followCamera(this.stars, false);

    this.moon = new Mesh(
      new PlaneGeometry(1, 1),
      new ShaderMaterial({
        name: 'sky-moon',
        vertexShader: MOON_VERTEX,
        fragmentShader: MOON_FRAGMENT,
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
        fog: false,
      }),
    );
    this.moon.name = 'sky-moon';
    this.moon.renderOrder = -2;
    this.moon.frustumCulled = false;
    // Sits along MOON_DIRECTION from the camera, facing it, about four times the real moon's size so it reads.
    this.moon.onBeforeRender = (_renderer, _scene, camera: Camera) => {
      const far = (camera as Camera & { far?: number }).far ?? 200;
      const distance = far * REACH * 0.95;
      const position = camera.getWorldPosition(new Vector3());
      this.moon.position.copy(position).addScaledVector(MOON_DIRECTION, distance);
      this.moon.quaternion.copy(camera.getWorldQuaternion(this.moon.quaternion));
      this.moon.scale.setScalar(distance * 0.07);
      this.moon.updateMatrixWorld(true);
    };

    this.ground = new Mesh(
      new PlaneGeometry(2, 2).rotateX(-Math.PI / 2),
      new ShaderMaterial({
        name: 'sky-ground',
        uniforms: {
          ground: { value: new Color(colours.ground) },
          line: { value: new Color(colours.line) },
          horizon: { value: new Color(colours.horizon) },
          minor: { value: GROUND_GRID.minor },
          major: { value: GROUND_GRID.major },
          fadeEnd: { value: 100 },
        },
        vertexShader: GROUND_VERTEX,
        fragmentShader: GROUND_FRAGMENT,
        fog: false,
        // Not drawn through a pool: it lies just under a flat plot, above the pool's water and floor.
        stencilWrite: true,
        stencilFunc: NotEqualStencilFunc,
        stencilRef: POOL_STENCIL,
      }),
    );
    this.ground.name = 'sky-ground';
    this.ground.position.y = GROUND_Y;
    this.ground.frustumCulled = false;
    const followGround = (_r: unknown, _s: unknown, camera: Camera): void => {
      const far = (camera as Camera & { far?: number }).far ?? 200;
      const position = camera.getWorldPosition(new Vector3());
      this.ground.position.set(position.x, this.groundY, position.z);
      this.ground.scale.setScalar(far * REACH);
      this.ground.material.uniforms['fadeEnd'].value = far * REACH * 0.9;
      this.ground.updateMatrixWorld(true);
    };
    this.ground.onBeforeRender = followGround;

    this.group.add(this.dome, this.stars, this.moon, this.ground);
    this.setMode('day');
  }

  /**
   * Lowers the ground below a sloped plot's lowest point (scene units, never above its usual level), so the plot's
   * ground shows wherever it dips below the floors.
   */
  setGroundLevel(y: number): void {
    this.groundY = Math.min(GROUND_Y, y);
    this.ground.position.y = this.groundY;
  }

  get current(): LightingMode {
    return this.mode;
  }

  /** Day: blue sky. Evening: night sky with stars and the moon. */
  setMode(mode: LightingMode): void {
    this.mode = mode;
    const c = SKY_COLOURS[mode];
    this.dome.material.uniforms['zenith'].value.set(c.zenith);
    this.dome.material.uniforms['horizon'].value.set(c.horizon);
    this.ground.material.uniforms['ground'].value.set(c.ground);
    this.ground.material.uniforms['line'].value.set(c.line);
    this.ground.material.uniforms['horizon'].value.set(c.horizon);
    const night = mode === 'evening';
    this.stars.visible = night;
    this.moon.visible = night;
  }

  dispose(): void {
    for (const object of [this.dome, this.ground, this.moon]) {
      object.geometry.dispose();
      object.material.dispose();
    }
    this.stars.geometry.dispose();
    this.stars.material.dispose();
    this.group.removeFromParent();
  }
}
