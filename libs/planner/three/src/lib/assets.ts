import {
  Box3,
  type Group,
  type Material,
  Mesh,
  RepeatWrapping,
  SRGBColorSpace,
  type Texture,
  TextureLoader,
  Vector3,
  type WebGLRenderer,
} from 'three';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

/** A loaded furniture model, measured once so every placed copy can be scaled to its catalogue size. */
export interface ModelTemplate {
  readonly root: Group;
  /** Model-space bounding box size and its centre-bottom point (where the footprint centre sits on the floor). */
  readonly size: Vector3;
  readonly base: Vector3;
}

export interface FloorTextures {
  readonly color: Texture;
  readonly normal: Texture;
  readonly roughness: Texture;
}

/**
 * Loads and caches what the planner draws: GLB models (Draco, meshopt and KTX2 decoders are served locally under
 * `assetBase`, never from a CDN), photo textures and floor material sets. Everything is cached by URL and released
 * by {@link dispose}; callers must not dispose cached geometries, materials or textures themselves.
 */
export class AssetCache {
  private readonly textureLoader = new TextureLoader();
  private readonly gltf: GLTFLoader;
  private readonly draco: DRACOLoader;
  private readonly ktx2: KTX2Loader;
  private readonly models = new Map<string, Promise<ModelTemplate>>();
  private readonly textures = new Map<string, Promise<Texture>>();
  private readonly owned = new Set<{ dispose(): void }>();

  constructor(
    private readonly renderer: WebGLRenderer,
    private readonly assetBase = '/planner/',
  ) {
    this.textureLoader.setCrossOrigin('anonymous');
    this.draco = new DRACOLoader().setDecoderPath(`${assetBase}draco/`);
    this.ktx2 = new KTX2Loader().setTranscoderPath(`${assetBase}basis/`).detectSupport(renderer);
    this.gltf = new GLTFLoader()
      .setDRACOLoader(this.draco)
      .setKTX2Loader(this.ktx2)
      .setMeshoptDecoder(MeshoptDecoder);
    this.gltf.setCrossOrigin('anonymous');
  }

  model(url: string): Promise<ModelTemplate> {
    return this.cached(this.models, url, async () => {
      const root = (await this.gltf.loadAsync(url)).scene;
      root.updateMatrixWorld(true);
      root.traverse((object) => {
        if (object instanceof Mesh) {
          object.castShadow = true;
          object.receiveShadow = true;
          this.owned.add(object.geometry);
          for (const material of materials(object)) {
            this.owned.add(material);
            for (const texture of texturesOf(material)) this.owned.add(texture);
          }
        }
      });
      const box = new Box3().setFromObject(root);
      const size = box.getSize(new Vector3());
      // Guard against flat models (a rug): never divide by zero when scaling.
      size.set(Math.max(size.x, 1e-4), Math.max(size.y, 1e-4), Math.max(size.z, 1e-4));
      const centre = box.getCenter(new Vector3());
      return { root, size, base: new Vector3(centre.x, box.min.y, centre.z) };
    });
  }

  /** A colour texture (photos, floor colour maps): sRGB, anisotropic, optionally repeating. */
  texture(url: string, options: { srgb?: boolean; repeat?: boolean } = {}): Promise<Texture> {
    const key = `${options.srgb === false ? 'linear' : 'srgb'}|${options.repeat ? 'repeat' : 'clamp'}|${url}`;
    return this.cached(this.textures, key, async () => {
      const texture = await this.textureLoader.loadAsync(url);
      if (options.srgb !== false) texture.colorSpace = SRGBColorSpace;
      if (options.repeat) texture.wrapS = texture.wrapT = RepeatWrapping;
      texture.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
      this.owned.add(texture);
      return texture;
    });
  }

  /** The three maps of a floor material, shipped under `assetBase` floors/<id>/. */
  floor(materialId: string): Promise<FloorTextures> {
    return this.textureSet('floors', materialId);
  }

  /** The three maps of a ground or garden material, shipped under `assetBase` ground/<id>/ (ADR-151). */
  ground(materialId: string): Promise<FloorTextures> {
    return this.textureSet('ground', materialId);
  }

  /** Colour, normal and roughness maps from `assetBase`<folder>/<id>/; ids are ours, never the user's. */
  async textureSet(folder: 'floors' | 'ground', materialId: string): Promise<FloorTextures> {
    if (!/^[a-z0-9-]+$/.test(materialId)) throw new Error('Unknown material');
    const base = `${this.assetBase}${folder}/${materialId}/`;
    const [color, normal, roughness] = await Promise.all([
      this.texture(`${base}color.webp`, { repeat: true }),
      this.texture(`${base}normal.webp`, { srgb: false, repeat: true }),
      this.texture(`${base}roughness.webp`, { srgb: false, repeat: true }),
    ]);
    return { color, normal, roughness };
  }

  /** Resolves once everything asked for so far, and whatever that asked for in turn, has loaded or failed. */
  async settled(): Promise<void> {
    for (let seen = -1; seen !== this.models.size + this.textures.size;) {
      seen = this.models.size + this.textures.size;
      await Promise.allSettled([...this.models.values(), ...this.textures.values()]);
      // What waited for them places its furniture and maps, and may ask for more.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  /** Registers something created from cached assets (a tinted material) so it is released with them. */
  own<T extends { dispose(): void }>(resource: T): T {
    this.owned.add(resource);
    return resource;
  }

  isOwned(resource: object): boolean {
    return this.owned.has(resource as { dispose(): void });
  }

  dispose(): void {
    for (const resource of this.owned) resource.dispose();
    this.owned.clear();
    this.models.clear();
    this.textures.clear();
    this.draco.dispose();
    this.ktx2.dispose();
  }

  private cached<T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
    let pending = cache.get(key);
    if (!pending) {
      pending = load();
      // A failure (expired link, offline) is not cached, so a later attempt can succeed.
      pending.catch(() => cache.delete(key));
      cache.set(key, pending);
    }
    return pending;
  }
}

export function materials(mesh: Mesh): Material[] {
  return Array.isArray(mesh.material) ? mesh.material : [mesh.material];
}

function texturesOf(material: Material): Texture[] {
  return Object.values(material).filter(
    (value): value is Texture => (value as Texture | null)?.isTexture === true,
  );
}
