import type { SceneItem } from '@spacecraft/shared/models';
import {
  BoxGeometry,
  Color,
  EdgesGeometry,
  Group,
  InstancedMesh,
  type Intersection,
  LineBasicMaterial,
  LineSegments,
  type Material,
  Mesh,
  MeshStandardMaterial,
  type Object3D,
  RingGeometry,
  MeshBasicMaterial,
  DoubleSide,
  CanvasTexture,
  SRGBColorSpace,
  Sprite,
  SpriteMaterial,
} from 'three';
import { type AssetCache, materials, type ModelTemplate } from './assets';
import { MM } from './room-builder';

/** What the furniture layer needs to know about a catalogue item. */
export interface FurnitureModel {
  readonly modelUrl: string | null;
  /** Variant name to colour, for tinting upholstery (materials named `fabric*`). */
  readonly variants: ReadonlyMap<string, string>;
}

export type FurnitureLookup = (catalogueItemId: string) => FurnitureModel | undefined;

/** Object names, so picking and tests can find items without holding references. */
export const FURNITURE_PART = {
  item: (id: string) => `item:${id}`,
  rotateHandle: 'rotate-handle',
  label: 'label',
} as const;

/** Height of a label's text above its item, and of the label itself, in metres. */
const LABEL_GAP = 0.12;
const LABEL_HEIGHT = 0.2;

const ACCENT = '#7a8f7b';
const WARNING = '#c0503a';
const TINTABLE = /^fabric/i;

interface Placed {
  readonly holder: Group;
  modelKey: string | null;
  /** The model clone or placeholder box under the holder. */
  body: Object3D | null;
  outline: LineSegments | null;
  /** The item's label (ADR-119) drawn as text above it; it owns its texture and material. */
  label: { text: string; sprite: Sprite } | null;
  /** Not selected, warned or labelled: it may be drawn as an instance. */
  plain: boolean;
}

/** Copies of one model drawn as instances once there are this many (PLAN section 21.9). */
const MIN_INSTANCED = 3;

export interface FurnitureLayerOptions {
  /** Draw plain copies of the same model as instanced meshes (the garden's trees, rocks and plants). */
  readonly instancing?: boolean;
}

/**
 * The placed furniture of one design. {@link sync} reconciles the scene graph with the design's items: it adds,
 * updates and removes holders, loads each catalogue model once and scales copies to their item's size (footprint
 * centred, base on the floor), tints upholstery for the chosen variant and shows a neutral box while a model loads
 * or when it has none. Geometries are shared with the cached template, so placing many copies stays cheap.
 */
export class FurnitureLayer {
  readonly group = new Group();
  private readonly placed = new Map<string, Placed>();
  private readonly tinted = new Map<string, Material>();
  private readonly boxGeometry = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  private readonly boxMaterial = new MeshStandardMaterial({
    color: new Color('#d9d2c6'),
    roughness: 0.9,
    metalness: 0,
  });
  private readonly edges = new EdgesGeometry(new BoxGeometry(1, 1, 1).translate(0, 0.5, 0));
  private readonly selectedLine = new LineBasicMaterial({ color: ACCENT });
  private readonly warningLine = new LineBasicMaterial({ color: WARNING });
  private readonly handleMaterial = new MeshBasicMaterial({
    color: ACCENT,
    transparent: true,
    opacity: 0.85,
    side: DoubleSide,
  });
  private handle: Mesh | null = null;
  private pending = 0;
  private batches: InstancedMesh[] = [];
  private batchQueued = false;
  /** What the last {@link sync} showed: the same again changes nothing. */
  private shown: {
    items: readonly SceneItem[];
    lookup: FurnitureLookup;
    selectedId: string | null;
    warned: ReadonlySet<string>;
  } | null = null;

  constructor(
    private readonly assets: AssetCache,
    private readonly onChange: () => void,
    private readonly onPending: (count: number) => void = () => undefined,
    private readonly options: FurnitureLayerOptions = {},
  ) {
    this.group.name = 'furniture';
  }

  sync(
    items: readonly SceneItem[],
    lookup: FurnitureLookup,
    selectedId: string | null,
    warned: ReadonlySet<string>,
  ): void {
    // Every step of a drag syncs every room: only the one it changed has work to do.
    const before = this.shown;
    if (
      before &&
      before.items === items &&
      before.lookup === lookup &&
      before.selectedId === selectedId &&
      sameIds(before.warned, warned)
    )
      return;
    this.shown = { items, lookup, selectedId, warned };
    /** A plain item came, went or changed, so the instanced copies are out of date. */
    let regroup = false;

    const keep = new Set(items.map((i) => i.id));
    for (const [id, placed] of this.placed) {
      if (!keep.has(id)) {
        regroup ||= placed.plain;
        this.group.remove(placed.holder);
        this.setLabel(placed, null, 0);
        this.placed.delete(id);
      }
    }

    for (const item of items) {
      let placed = this.placed.get(item.id);
      if (!placed) {
        const holder = new Group();
        holder.name = FURNITURE_PART.item(item.id);
        holder.userData['itemId'] = item.id;
        holder.matrixAutoUpdate = false; // Worked out below, only when the item moves.
        this.group.add(holder);
        placed = { holder, modelKey: null, body: null, outline: null, label: null, plain: false };
        this.placed.set(item.id, placed);
      }
      const { holder } = placed;
      const [x, y, z] = [item.position.x * MM, item.position.elevationMm * MM, -item.position.y * MM];
      const turn = (item.rotationDeg * Math.PI) / 180;
      const p = holder.position;
      const wasPlain = placed.plain;
      let changed = p.x !== x || p.y !== y || p.z !== z || holder.rotation.y !== turn;
      if (changed) {
        p.set(x, y, z);
        holder.rotation.set(0, turn, 0);
        holder.updateMatrix();
      }

      const model = lookup(item.catalogueItemId);
      const key = `${model?.modelUrl ?? 'box'}|${item.variant ?? ''}|${item.dimensionsMm.w}x${item.dimensionsMm.d}x${item.dimensionsMm.h}`;
      if (placed.modelKey !== key) {
        placed.modelKey = key;
        changed = true;
        this.setBody(placed, this.box(item));
        if (model?.modelUrl) {
          const target = placed;
          this.onPending(++this.pending);
          void this.assets
            .model(model.modelUrl)
            .then((template) => {
              // Ignore a load that finishes after the item changed again or was removed.
              if (target.modelKey !== key || this.placed.get(item.id) !== target) return;
              this.setBody(target, this.instance(template, item, model));
              if (this.options.instancing) this.batchSoon();
              this.onChange();
            })
            .catch(() => {
              // Keep the placeholder box: the model link expired or the file is unreadable.
            })
            .finally(() => this.onPending(--this.pending));
        }
      }

      this.setLabel(placed, item.label ?? null, item.dimensionsMm.h * MM);

      const outlined = item.id === selectedId || warned.has(item.id);
      placed.plain = !outlined && !item.label;
      regroup ||= placed.plain !== wasPlain || (placed.plain && changed);
      if (outlined) {
        placed.outline ??= new LineSegments(this.edges, this.selectedLine);
        placed.outline.material = warned.has(item.id) ? this.warningLine : this.selectedLine;
        placed.outline.scale.set(
          item.dimensionsMm.w * MM,
          item.dimensionsMm.h * MM,
          item.dimensionsMm.d * MM,
        );
        placed.outline.name = 'outline';
        if (!placed.outline.parent) holder.add(placed.outline);
      } else if (placed.outline) {
        holder.remove(placed.outline);
        placed.outline = null;
      }
    }

    this.syncHandle(items.find((i) => i.id === selectedId && !i.locked) ?? null);
    if (this.options.instancing && regroup) this.batch();
    // Also when nothing is loading (an empty design): the view can tell its models are all shown.
    this.onPending(this.pending);
    this.onChange();
  }

  /** The item id under a ray hit, including a hit on an instanced copy. */
  static itemIdOfHit(hit: Pick<Intersection, 'object' | 'instanceId'>): string | null {
    const ids = hit.object.userData['itemIds'] as readonly string[] | undefined;
    if (ids && hit.instanceId !== undefined) return ids[hit.instanceId] ?? null;
    return FurnitureLayer.itemIdOf(hit.object);
  }

  /** The item id under a ray hit, walking up from the mesh that was hit. */
  static itemIdOf(object: Object3D | null): string | null {
    for (let o: Object3D | null = object; o; o = o.parent) {
      const id = o.userData['itemId'];
      if (typeof id === 'string') return id;
    }
    return null;
  }

  /** How many instanced meshes draw plain copies now (for tests and the performance budget). */
  get instancedMeshes(): readonly InstancedMesh[] {
    return this.batches;
  }

  dispose(): void {
    this.clearBatches();
    for (const placed of this.placed.values()) this.setLabel(placed, null, 0);
    this.group.clear();
    this.placed.clear();
    for (const material of this.tinted.values()) material.dispose();
    this.tinted.clear();
    this.boxGeometry.dispose();
    this.boxMaterial.dispose();
    this.edges.dispose();
    this.selectedLine.dispose();
    this.warningLine.dispose();
    this.handleMaterial.dispose();
    this.handle?.geometry.dispose();
  }

  /** Once a model arrives, after the other loads finishing in the same task. */
  private batchSoon(): void {
    if (this.batchQueued) return;
    this.batchQueued = true;
    queueMicrotask(() => {
      this.batchQueued = false;
      this.batch();
      this.onChange();
    });
  }

  /**
   * Plain copies of a loaded model (any size, one variant), {@link MIN_INSTANCED} or more, become one instanced mesh
   * per part of the model; their own bodies are hidden (so neither drawn nor picked). Rebuilt when a plain item
   * changes, not for the selected one being dragged: only the matrices are new, the geometries and materials stay
   * shared with the cached model.
   */
  private batch(): void {
    this.clearBatches();
    const groups = new Map<string, Placed[]>();
    for (const placed of this.placed.values()) {
      if (placed.body) placed.body.visible = true;
      if (!placed.plain || placed.body?.name !== 'model' || !placed.modelKey) continue;
      // The model and variant, without the size.
      const key = placed.modelKey.slice(0, placed.modelKey.lastIndexOf('|'));
      const list = groups.get(key) ?? [];
      list.push(placed);
      groups.set(key, list);
    }
    this.group.updateMatrixWorld(true);
    const toLayer = this.group.matrixWorld.clone().invert();
    for (const list of groups.values()) {
      if (list.length < MIN_INSTANCED) continue;
      const parts = list.map((p) => meshesOf(p.body));
      const first = parts[0];
      // Copies of one template share their geometries part for part; anything else is drawn as it is.
      if (
        !parts.every(
          (m) => m.length === first.length && m.every((mesh, k) => mesh.geometry === first[k].geometry),
        )
      )
        continue;
      first.forEach((mesh, k) => {
        const instanced = new InstancedMesh(mesh.geometry, mesh.material, list.length);
        parts.forEach((m, i) => instanced.setMatrixAt(i, toLayer.clone().multiply(m[k].matrixWorld)));
        instanced.instanceMatrix.needsUpdate = true;
        instanced.computeBoundingSphere();
        instanced.castShadow = true;
        instanced.receiveShadow = true;
        instanced.name = 'instanced';
        instanced.userData['itemIds'] = list.map((p) => p.holder.userData['itemId'] as string);
        this.group.add(instanced);
        this.batches.push(instanced);
      });
      for (const p of list) if (p.body) p.body.visible = false;
    }
  }

  private clearBatches(): void {
    for (const b of this.batches) {
      b.removeFromParent();
      b.dispose();
    }
    this.batches = [];
  }

  private setBody(placed: Placed, body: Object3D): void {
    if (placed.body) placed.holder.remove(placed.body);
    placed.body = body;
    // Nothing inside a body moves on its own: without this three works out every part's matrix on every frame.
    body.traverse((o) => {
      o.updateMatrix();
      o.matrixAutoUpdate = false;
    });
    placed.holder.add(body);
  }

  /**
   * Shows `text` above the item, or removes the label. The text is drawn on a canvas (never parsed as markup); without
   * a 2D canvas (tests) there is no label.
   */
  private setLabel(placed: Placed, text: string | null, topY: number): void {
    if (placed.label && placed.label.text !== text) {
      placed.holder.remove(placed.label.sprite);
      placed.label.sprite.material.map?.dispose();
      placed.label.sprite.material.dispose();
      placed.label = null;
    }
    if (text && !placed.label) {
      const sprite = labelSprite(text);
      if (!sprite) return;
      placed.label = { text, sprite };
      placed.holder.add(sprite);
    }
    placed.label?.sprite.position.set(0, topY + LABEL_GAP + LABEL_HEIGHT / 2, 0);
  }

  private box(item: SceneItem): Mesh {
    const box = new Mesh(this.boxGeometry, this.boxMaterial);
    box.scale.set(item.dimensionsMm.w * MM, item.dimensionsMm.h * MM, item.dimensionsMm.d * MM);
    box.castShadow = true;
    box.receiveShadow = true;
    box.name = 'placeholder';
    return box;
  }

  private instance(template: ModelTemplate, item: SceneItem, model: FurnitureModel): Object3D {
    const copy = template.root.clone(true);
    const sx = (item.dimensionsMm.w * MM) / template.size.x;
    const sy = (item.dimensionsMm.h * MM) / template.size.y;
    const sz = (item.dimensionsMm.d * MM) / template.size.z;
    copy.scale.set(sx, sy, sz);
    copy.position.set(-template.base.x * sx, -template.base.y * sy, -template.base.z * sz);
    const colour = item.variant ? model.variants.get(item.variant) : undefined;
    if (colour) {
      copy.traverse((object) => {
        if (object instanceof Mesh) {
          const list = materials(object).map((m) => (TINTABLE.test(m.name) ? this.tint(m, colour) : m));
          object.material = Array.isArray(object.material) ? list : list[0];
        }
      });
    }
    const wrapper = new Group();
    wrapper.name = 'model';
    wrapper.add(copy);
    return wrapper;
  }

  /** One tinted copy per (material, colour), shared by every item using it. */
  private tint(material: Material, colour: string): Material {
    const key = `${material.uuid}|${colour}`;
    let tinted = this.tinted.get(key);
    if (!tinted) {
      const copy = (material as MeshStandardMaterial).clone();
      const target = new Color(colour);
      // Darker upholstery parts (piping, cushions) keep their relative shade.
      if (/dark/i.test(material.name)) target.multiplyScalar(0.72);
      copy.color = target;
      tinted = copy;
      this.tinted.set(key, tinted);
    }
    return tinted;
  }

  private syncHandle(item: SceneItem | null): void {
    if (!item) {
      if (this.handle) this.handle.visible = false;
      return;
    }
    const radius = (Math.hypot(item.dimensionsMm.w, item.dimensionsMm.d) / 2) * MM + 0.15;
    if (!this.handle || this.handle.userData['radius'] !== radius) {
      this.handle?.geometry.dispose();
      const geometry = new RingGeometry(radius, radius + 0.06, 64).rotateX(-Math.PI / 2);
      if (this.handle) {
        this.handle.geometry = geometry;
      } else {
        this.handle = new Mesh(geometry, this.handleMaterial);
        this.handle.name = FURNITURE_PART.rotateHandle;
        this.handle.renderOrder = 2;
        this.group.add(this.handle);
      }
      this.handle.userData['radius'] = radius;
    }
    this.handle.userData['itemId'] = undefined;
    this.handle.userData['rotateItemId'] = item.id;
    this.handle.visible = true;
    this.handle.position.set(
      item.position.x * MM,
      item.position.elevationMm * MM + 0.01,
      -item.position.y * MM,
    );
  }
}

/** A text label that always faces the camera: dark text on a soft light pill. Null without a 2D canvas. */
function labelSprite(text: string): Sprite | null {
  const canvas = typeof document === 'undefined' ? null : document.createElement('canvas');
  const context = canvas ? context2d(canvas) : null;
  if (!canvas || !context) return null;
  const font = '600 40px Inter, system-ui, sans-serif';
  context.font = font;
  const width = Math.ceil(context.measureText(text).width) + 48;
  canvas.width = width;
  canvas.height = 64;
  context.font = font;
  context.fillStyle = 'rgba(250, 248, 245, 0.92)';
  context.beginPath();
  context.roundRect(0, 0, width, 64, 32);
  context.fill();
  context.fillStyle = '#1e1e1e';
  context.textBaseline = 'middle';
  context.fillText(text, 24, 34);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  const sprite = new Sprite(new SpriteMaterial({ map: texture, transparent: true }));
  sprite.scale.set((LABEL_HEIGHT * width) / 64, LABEL_HEIGHT, 1);
  sprite.name = FURNITURE_PART.label;
  sprite.renderOrder = 3;
  return sprite;
}

/** jsdom's canvas throws "not implemented" rather than returning null. */
function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  try {
    return canvas.getContext('2d');
  } catch {
    return null;
  }
}

function sameIds(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a === b || (a.size === b.size && [...a].every((id) => b.has(id)));
}

function meshesOf(body: Object3D | null): Mesh[] {
  const meshes: Mesh[] = [];
  body?.traverse((o) => {
    if (o instanceof Mesh) meshes.push(o);
  });
  return meshes;
}
