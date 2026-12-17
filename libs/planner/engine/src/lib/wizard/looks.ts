import type { SceneDocument } from '@spacecraft/shared/models';
import type { Sheen } from '../scene/limits';
import type { WizardRoomType } from './rules';

/**
 * The room wizard's four looks (PLAN 19.2, ADR-137): a wall paint, a floor and a ceiling, all from the planner's own
 * palettes and open-licence floors. Kitchens and bathrooms get a tiled floor instead of wood or carpet.
 */
export interface WizardLook {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly wallColour: string;
  readonly sheen: Sheen;
  readonly floor: string;
  /** The floor for kitchens and bathrooms. */
  readonly wetFloor: string;
  readonly ceilingColour: string;
}

export const WIZARD_LOOKS: readonly WizardLook[] = [
  {
    id: 'light',
    name: 'Light and natural',
    description: 'Warm white walls and a light oak floor.',
    wallColour: '#F2EEE8',
    sheen: 'matte',
    floor: 'oak',
    wetFloor: 'marble',
    ceilingColour: '#FFFFFF',
  },
  {
    id: 'calm',
    name: 'Calm',
    description: 'Soft green walls and a beige carpet.',
    wallColour: '#C9D3C2',
    sheen: 'matte',
    floor: 'carpet-beige',
    wetFloor: 'stone-tile',
    ceilingColour: '#FAF8F5',
  },
  {
    id: 'warm',
    name: 'Warm',
    description: 'Clay walls and a rustic pine floor.',
    wallColour: '#E2B99C',
    sheen: 'satin',
    floor: 'pine',
    wetFloor: 'stone-tile',
    ceilingColour: '#F2EEE8',
  },
  {
    id: 'dark',
    name: 'Dark and modern',
    description: 'Slate blue walls and polished concrete.',
    wallColour: '#4F6478',
    sheen: 'satin',
    floor: 'concrete',
    wetFloor: 'black-tile',
    ceilingColour: '#FFFFFF',
  },
];

const WET_ROOMS: ReadonlySet<WizardRoomType> = new Set<WizardRoomType>(['kitchen', 'bathroom']);

export function wizardLook(id: string): WizardLook {
  return WIZARD_LOOKS.find((l) => l.id === id) ?? WIZARD_LOOKS[0];
}

/** The scene with the look's paint on every wall, its floor and its ceiling; per-wall finishes are cleared. */
export function applyLook(scene: SceneDocument, look: WizardLook, roomType: WizardRoomType): SceneDocument {
  return {
    ...scene,
    finishes: {
      wallDefault: { kind: 'paint', colour: look.wallColour, sheen: look.sheen },
      walls: {},
      floor: { materialId: WET_ROOMS.has(roomType) ? look.wetFloor : look.floor, rotationDeg: 0 },
      ceiling: { colour: look.ceilingColour },
    },
  };
}
