import type { PerspectiveCamera } from 'three';

/** Eye height for the walkthrough, in metres. */
export const EYE_HEIGHT = 1.6;
const WALK_SPEED = 1.4; // metres per second, an easy indoor pace
const LOOK_SPEED = 0.005; // radians per pixel dragged
const KEYS: Record<string, [number, number]> = {
  KeyW: [0, 1],
  ArrowUp: [0, 1],
  KeyS: [0, -1],
  ArrowDown: [0, -1],
  KeyA: [-1, 0],
  ArrowLeft: [-1, 0],
  KeyD: [1, 0],
  ArrowRight: [1, 0],
};

/**
 * First-person walkthrough (CLAUDE.md section 5): drag to look around, walk with WASD or the arrow keys, or with
 * an on-screen joystick through {@link setJoystick}. `canStandAt` keeps the viewer inside the room; against a wall
 * the viewer slides along it rather than stopping dead. Call {@link update} every frame while {@link moving}.
 */
export class WalkControls {
  private yaw = 0;
  private pitch = 0;
  private readonly pressed = new Set<string>();
  private joystick: [number, number] = [0, 0];
  private enabled = false;

  /**
   * `canStandAt` keeps the viewer inside; `groundAt` gives the height of the ground at a spot it may stand on, in
   * scene units (a stair's tread, an upper floor; 0 in a room on its own).
   */
  constructor(
    private readonly camera: PerspectiveCamera,
    private readonly canStandAt: (x: number, z: number) => boolean,
    private readonly onChange: () => void,
    private readonly groundAt: (x: number, z: number) => number = () => 0,
  ) {}

  /** Puts the viewer at (x, z) looking along `yaw` (radians, 0 = north), tilted by `pitch` (negative = down). */
  place(x: number, z: number, yaw: number, pitch = 0): void {
    this.yaw = yaw;
    this.pitch = pitch;
    this.camera.position.set(x, this.groundAt(x, z) + EYE_HEIGHT, z);
    this.apply();
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.pressed.clear();
      this.joystick = [0, 0];
    }
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  /** Looks around by a pointer drag of (dx, dy) pixels. */
  look(dx: number, dy: number): void {
    if (!this.enabled) return;
    this.yaw -= dx * LOOK_SPEED;
    this.pitch = Math.max(-1.2, Math.min(1.2, this.pitch - dy * LOOK_SPEED));
    this.apply();
  }

  /** Joystick deflection: x strafes right, y walks forward, each in -1..1. */
  setJoystick(x: number, y: number): void {
    this.joystick = [clamp(x), clamp(y)];
  }

  /** Returns true when the key was a walking key (so the caller can prevent scrolling). */
  key(code: string, down: boolean): boolean {
    if (!this.enabled || !(code in KEYS)) return false;
    if (down) this.pressed.add(code);
    else this.pressed.delete(code);
    return true;
  }

  get moving(): boolean {
    return this.enabled && (this.pressed.size > 0 || this.joystick[0] !== 0 || this.joystick[1] !== 0);
  }

  /** Advances by `seconds`; true when the camera moved. */
  update(seconds: number): boolean {
    if (!this.moving) return false;
    let [strafe, forward] = this.joystick;
    for (const code of this.pressed) {
      strafe += KEYS[code][0];
      forward += KEYS[code][1];
    }
    const length = Math.hypot(strafe, forward);
    if (length === 0) return false;
    const step = (WALK_SPEED * Math.min(seconds, 0.1)) / Math.max(1, length);
    // Forward is -z at yaw 0 (north); strafing is to the viewer's right.
    const dx = (-Math.sin(this.yaw) * forward + Math.cos(this.yaw) * strafe) * step;
    const dz = (-Math.cos(this.yaw) * forward - Math.sin(this.yaw) * strafe) * step;
    const { x, z } = this.camera.position;
    let to: [number, number];
    if (this.canStandAt(x + dx, z + dz)) {
      to = [x + dx, z + dz];
    } else if (this.canStandAt(x + dx, z)) {
      to = [x + dx, z];
    } else if (this.canStandAt(x, z + dz)) {
      to = [x, z + dz];
    } else {
      return false;
    }
    this.camera.position.set(to[0], this.groundAt(to[0], to[1]) + EYE_HEIGHT, to[1]);
    this.onChange();
    return true;
  }

  private apply(): void {
    this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    this.camera.updateMatrixWorld();
    this.onChange();
  }
}

const clamp = (v: number): number => Math.max(-1, Math.min(1, Number.isFinite(v) ? v : 0));
