import type { RoomGeometry } from '@spacecraft/shared/models';
import { emptyScene } from '../scene/limits';
import { furnishRoom, type FurnishResult, type WizardCatalogue } from './furnish';
import { applyLook, wizardLook } from './looks';
import type { WizardLevel, WizardRoomType } from './rules';

export interface WizardDesignInput {
  readonly roomType: WizardRoomType;
  readonly geometry: RoomGeometry;
  readonly lookId: string;
  readonly level: WizardLevel;
  readonly seed: number;
  readonly catalogue: WizardCatalogue;
}

/** The first design of a wizard room: the look's finishes, then the furniture (PLAN 19.2 steps 4 and 5). */
export function wizardDesign(input: WizardDesignInput): FurnishResult {
  const scene = applyLook(emptyScene(), wizardLook(input.lookId), input.roomType);
  return furnishRoom({ ...input, scene });
}
