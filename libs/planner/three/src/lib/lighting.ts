import {
  Color,
  DirectionalLight,
  Group,
  HemisphereLight,
  PMREMGenerator,
  PointLight,
  type Scene,
  type Texture,
  type WebGLRenderer,
} from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

export type LightingMode = 'day' | 'evening';

/** Room size in scene units, for placing the lights. */
export interface LightingBounds {
  readonly centreX: number;
  readonly centreZ: number;
  readonly width: number;
  readonly depth: number;
  readonly height: number;
}

const MODES = {
  day: {
    // Behind the sky dome (ADR-135): its horizon colour, should a frame ever draw before it.
    background: '#dceaf5',
    hemisphere: { sky: '#ffffff', ground: '#d8d2c8', intensity: 1.1 },
    sun: { colour: '#fff4e2', intensity: 2.2 },
    lamp: 0,
    environment: 0.55,
  },
  evening: {
    background: '#1c2846',
    hemisphere: { sky: '#ffd8a8', ground: '#3a332c', intensity: 0.35 },
    sun: { colour: '#ff9a5a', intensity: 0.35 },
    lamp: 9,
    environment: 0.12,
  },
} as const;

/**
 * Default lighting (CLAUDE.md section 5): a sky/ground fill, a sun casting soft shadows through the room and a
 * procedural environment (three's RoomEnvironment, so no HDRI download) for gentle reflections. Evening dims the
 * daylight and switches on a warm ceiling lamp. Shadow maps are smaller on phones.
 */
export class LightingRig {
  readonly group = new Group();
  private readonly hemisphere = new HemisphereLight();
  private readonly sun = new DirectionalLight();
  private readonly lamp = new PointLight('#ffcf94', 0, 0, 2);
  private readonly environment: Texture;
  private mode: LightingMode = 'day';

  constructor(
    private readonly scene: Scene,
    renderer: WebGLRenderer,
    shadowMapSize: number,
  ) {
    this.group.name = 'lighting';
    const pmrem = new PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    this.environment = pmrem.fromScene(room, 0.04).texture;
    room.dispose();
    pmrem.dispose();
    scene.environment = this.environment;

    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(shadowMapSize, shadowMapSize);
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.02;
    this.sun.shadow.radius = 4;
    this.lamp.castShadow = false;
    this.group.add(this.hemisphere, this.sun, this.sun.target, this.lamp);
    scene.add(this.group);
    this.setMode('day');
  }

  /** Aims the sun and lamp at the room and fits the shadow camera around it. */
  fit(bounds: LightingBounds): void {
    const span = Math.max(bounds.width, bounds.depth) / 2 + 0.5;
    this.sun.target.position.set(bounds.centreX, 0, bounds.centreZ);
    this.sun.position.set(
      bounds.centreX + span * 0.8,
      bounds.height + span * 2.2,
      bounds.centreZ + span * 0.6,
    );
    const camera = this.sun.shadow.camera;
    camera.left = -span * 1.3;
    camera.right = span * 1.3;
    camera.top = span * 1.3;
    camera.bottom = -span * 1.3;
    camera.near = 0.1;
    camera.far = bounds.height + span * 6;
    camera.updateProjectionMatrix();
    this.lamp.position.set(bounds.centreX, bounds.height - 0.25, bounds.centreZ);
    this.lamp.distance = Math.max(bounds.width, bounds.depth) * 2.5;
  }

  setMode(mode: LightingMode): void {
    this.mode = mode;
    const m = MODES[mode];
    this.scene.background = new Color(m.background);
    this.hemisphere.color.set(m.hemisphere.sky);
    this.hemisphere.groundColor.set(m.hemisphere.ground);
    this.hemisphere.intensity = m.hemisphere.intensity;
    this.sun.color.set(m.sun.colour);
    this.sun.intensity = m.sun.intensity;
    this.lamp.intensity = m.lamp;
    this.scene.environmentIntensity = m.environment;
  }

  get current(): LightingMode {
    return this.mode;
  }

  dispose(): void {
    this.scene.remove(this.group);
    this.sun.shadow.map?.dispose();
    this.sun.dispose();
    this.hemisphere.dispose();
    this.lamp.dispose();
    this.environment.dispose();
    if (this.scene.environment === this.environment) this.scene.environment = null;
  }
}
