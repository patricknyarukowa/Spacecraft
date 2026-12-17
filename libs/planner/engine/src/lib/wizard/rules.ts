import type { SeedItemKey } from './seed-items.generated';

/**
 * The room wizard's furnishing rules (PLAN 19.2, ADR-137): for each room type, an ordered list of pieces. The first
 * piece is the anchor (the bed, the sofa, the table); the rest are placed after it, in order, by their rule.
 */

export const WIZARD_ROOM_TYPES = [
  'living',
  'bedroom',
  'kids',
  'kitchen',
  'dining',
  'bathroom',
  'office',
  'hallway',
] as const;
export type WizardRoomType = (typeof WIZARD_ROOM_TYPES)[number];

/** The Furnish room names (ADR-128), so the wizard and the Furnish panel say the same thing. */
export const WIZARD_ROOM_NAMES: Readonly<Record<WizardRoomType, string>> = {
  living: 'Living room',
  bedroom: 'Bedroom',
  kids: "Kids' room",
  kitchen: 'Kitchen',
  dining: 'Dining room',
  bathroom: 'Bathroom',
  office: 'Office',
  hallway: 'Hallway',
};

export const WIZARD_LEVELS = ['empty', 'essentials', 'full'] as const;
export type WizardLevel = (typeof WIZARD_LEVELS)[number];

/** What a wall position is scored on; candidates within a small margin of the best are equally good. */
export type WallPreference = 'centred' | 'corner' | 'awayFromDoor' | 'nearDoor' | 'longWall';

export type PiecePlacement =
  /** Back against a wall. */
  | { readonly kind: 'wall'; readonly prefer: readonly WallPreference[] }
  /** Back against the wall opposite `of`, lined up with it (a TV unit facing the sofa). */
  | { readonly kind: 'facing'; readonly of: string }
  /** Either side of `of`, backs lined up (bedside tables); `count` sides, the rest tried in seeded order. */
  | { readonly kind: 'beside'; readonly of: string; readonly gapMm: number }
  /** In front of `of`, the same way round (a coffee table, a desk chair). */
  | { readonly kind: 'front'; readonly of: string; readonly gapMm: number }
  /** Either side of `of`, turned to face it (an armchair by the coffee table). */
  | { readonly kind: 'flank'; readonly of: string; readonly gapMm: number }
  /** Round a table, facing it: the long sides first, then the ends. */
  | { readonly kind: 'around'; readonly of: string; readonly gapMm: number; readonly sides: 'long' | 'ends' }
  /** A rug under `of`, moved `towardsFrontMm` towards its front. */
  | { readonly kind: 'under'; readonly of: string; readonly towardsFrontMm: number }
  /** Standing on each `of` (a lamp on each bedside table). */
  | { readonly kind: 'on'; readonly of: string }
  /** On the wall above each `of`, at the item's own mounting height (a mirror cabinet over the basin). */
  | { readonly kind: 'above'; readonly of: string }
  /** Along the same wall as the last item tagged `of`, carrying on away from the corner (a kitchen run). */
  | { readonly kind: 'next'; readonly of: string; readonly gapMm: number }
  /** In the open middle of the room, lined up with the longest wall. */
  | { readonly kind: 'centre' }
  /** Just inside a door (a doormat). */
  | { readonly kind: 'door' };

export interface WizardPiece {
  readonly id: string;
  /** What the wizard calls it when it is left out ("Wardrobe"). */
  readonly name: string;
  /** Essentials are placed for Essentials and Fully furnished; the rest only for Fully furnished. */
  readonly level: 'essentials' | 'full';
  /** Equally good items, tried in seeded order. */
  readonly items: readonly SeedItemKey[];
  /** Tried in this order when none of `items` fits (a single bed in a small bedroom). */
  readonly fallback?: readonly SeedItemKey[];
  readonly place: PiecePlacement;
  /** How many to place (both bedside tables, four chairs). Default 1. */
  readonly count?: number;
  /** Clear floor kept in front of it, in millimetres (PLAN 19.2: 600 for beds, sofas, wardrobes; 750 drawers). */
  readonly walkwayMm?: number;
  /** Labels other pieces refer to with `of` (a kitchen run's modules). */
  readonly tags?: readonly string[];
}

const BED_WALKWAY = 600;
const SEATING_WALKWAY = 600;
const WARDROBE_WALKWAY = 600;
const DRAWERS_WALKWAY = 750;
const KITCHEN_WALKWAY = 750;
const FIXTURE_WALKWAY = 600;

const kitchenRun: readonly WizardPiece[] = [
  {
    id: 'fridge',
    name: 'Fridge',
    level: 'essentials',
    items: ['kitchenFridge'],
    fallback: ['kitchenFridgeSmall'],
    place: { kind: 'wall', prefer: ['corner', 'longWall', 'awayFromDoor'] },
    walkwayMm: KITCHEN_WALKWAY,
    tags: ['run'],
  },
  {
    id: 'sink',
    name: 'Sink',
    level: 'essentials',
    items: ['kitchenSink'],
    place: { kind: 'next', of: 'run', gapMm: 0 },
    walkwayMm: KITCHEN_WALKWAY,
    tags: ['run', 'base'],
  },
  {
    id: 'worktop',
    name: 'Base cabinet',
    level: 'essentials',
    items: ['kitchenCabinet'],
    place: { kind: 'next', of: 'run', gapMm: 0 },
    walkwayMm: KITCHEN_WALKWAY,
    tags: ['run', 'base'],
  },
  {
    id: 'stove',
    name: 'Cooker',
    level: 'essentials',
    items: ['kitchenStove', 'kitchenStoveElectric'],
    place: { kind: 'next', of: 'run', gapMm: 0 },
    walkwayMm: KITCHEN_WALKWAY,
    tags: ['run'],
  },
  {
    id: 'dishwasher',
    name: 'Dishwasher',
    level: 'full',
    items: ['dishwasher'],
    place: { kind: 'next', of: 'run', gapMm: 0 },
    walkwayMm: KITCHEN_WALKWAY,
    tags: ['run', 'base'],
  },
  {
    id: 'drawers',
    name: 'Drawer cabinet',
    level: 'full',
    items: ['kitchenCabinetDrawer'],
    place: { kind: 'next', of: 'run', gapMm: 0 },
    walkwayMm: KITCHEN_WALKWAY,
    tags: ['run', 'base'],
  },
  {
    id: 'wallCabinets',
    name: 'Wall cabinets',
    level: 'full',
    items: ['kitchenCabinetUpper'],
    place: { kind: 'above', of: 'base' },
    count: 8,
  },
  {
    id: 'hood',
    name: 'Cooker hood',
    level: 'full',
    items: ['hoodModern'],
    place: { kind: 'above', of: 'stove' },
  },
];

export const WIZARD_RULES: Readonly<Record<WizardRoomType, readonly WizardPiece[]>> = {
  bedroom: [
    {
      id: 'bed',
      name: 'Bed',
      level: 'essentials',
      items: ['bedDouble'],
      fallback: ['bedSingle'],
      place: { kind: 'wall', prefer: ['centred', 'awayFromDoor'] },
      walkwayMm: BED_WALKWAY,
    },
    {
      id: 'bedside',
      name: 'Bedside tables',
      level: 'essentials',
      items: ['cabinetBed', 'cabinetBedDrawer'],
      place: { kind: 'beside', of: 'bed', gapMm: 50 },
      count: 2,
    },
    {
      id: 'wardrobe',
      name: 'Wardrobe',
      level: 'essentials',
      items: ['bookcaseClosedDoors'],
      place: { kind: 'wall', prefer: ['corner'] },
      walkwayMm: WARDROBE_WALKWAY,
    },
    {
      id: 'lamps',
      name: 'Bedside lamps',
      level: 'full',
      items: ['lampRoundTable', 'lampSquareTable'],
      place: { kind: 'on', of: 'bedside' },
      count: 2,
    },
    {
      id: 'drawers',
      name: 'Chest of drawers',
      level: 'full',
      items: ['chestOfDrawers'],
      place: { kind: 'wall', prefer: ['centred'] },
      walkwayMm: DRAWERS_WALKWAY,
    },
    {
      id: 'rug',
      name: 'Rug',
      level: 'full',
      items: ['rugRectangle', 'rugRounded'],
      place: { kind: 'under', of: 'bed', towardsFrontMm: 500 },
    },
    {
      id: 'plant',
      name: 'Plant',
      level: 'full',
      items: ['pottedPlant'],
      place: { kind: 'wall', prefer: ['corner'] },
    },
  ],
  kids: [
    {
      id: 'bed',
      name: 'Bed',
      level: 'essentials',
      items: ['bedSingle', 'bedBunk'],
      fallback: ['cot'],
      place: { kind: 'wall', prefer: ['corner', 'awayFromDoor'] },
      walkwayMm: BED_WALKWAY,
    },
    {
      id: 'desk',
      name: 'Desk',
      level: 'essentials',
      items: ['desk'],
      place: { kind: 'wall', prefer: ['centred'] },
    },
    {
      id: 'chair',
      name: 'Desk chair',
      level: 'essentials',
      items: ['chairDesk'],
      place: { kind: 'front', of: 'desk', gapMm: 20 },
    },
    {
      id: 'bedside',
      name: 'Bedside table',
      level: 'full',
      items: ['cabinetBed'],
      place: { kind: 'beside', of: 'bed', gapMm: 50 },
    },
    {
      id: 'storage',
      name: 'Low bookcase',
      level: 'full',
      items: ['bookcaseOpenLow'],
      place: { kind: 'wall', prefer: ['corner'] },
    },
    {
      id: 'toys',
      name: 'Toy basket',
      level: 'full',
      items: ['basket'],
      place: { kind: 'wall', prefer: ['corner'] },
    },
    {
      id: 'rug',
      name: 'Rug',
      level: 'full',
      items: ['rugRound', 'rugSquare'],
      place: { kind: 'centre' },
    },
  ],
  living: [
    {
      id: 'sofa',
      name: 'Sofa',
      level: 'essentials',
      items: ['loungeSofa', 'loungeDesignSofa'],
      place: { kind: 'wall', prefer: ['centred', 'longWall'] },
      walkwayMm: SEATING_WALKWAY,
    },
    {
      id: 'coffeeTable',
      name: 'Coffee table',
      level: 'essentials',
      items: ['tableCoffee', 'tableCoffeeGlass'],
      fallback: ['tableCoffeeSquare'],
      place: { kind: 'front', of: 'sofa', gapMm: 400 },
    },
    {
      id: 'tvUnit',
      name: 'TV unit',
      level: 'essentials',
      items: ['cabinetTelevision', 'cabinetTelevisionDoors'],
      place: { kind: 'facing', of: 'sofa' },
    },
    {
      id: 'tv',
      name: 'Television',
      level: 'full',
      items: ['televisionModern'],
      place: { kind: 'on', of: 'tvUnit' },
    },
    {
      id: 'armchair',
      name: 'Armchair',
      level: 'full',
      items: ['loungeChair', 'loungeDesignChair'],
      place: { kind: 'flank', of: 'coffeeTable', gapMm: 350 },
    },
    {
      id: 'rug',
      name: 'Rug',
      level: 'full',
      items: ['rugRectangle', 'rugRounded'],
      place: { kind: 'under', of: 'coffeeTable', towardsFrontMm: 0 },
    },
    {
      id: 'floorLamp',
      name: 'Floor lamp',
      level: 'full',
      items: ['lampRoundFloor'],
      place: { kind: 'beside', of: 'sofa', gapMm: 100 },
    },
    {
      id: 'bookcase',
      name: 'Bookcase',
      level: 'full',
      items: ['bookcaseOpen'],
      place: { kind: 'wall', prefer: ['corner'] },
    },
    {
      id: 'plant',
      name: 'Plant',
      level: 'full',
      items: ['pottedPlant'],
      place: { kind: 'wall', prefer: ['corner'] },
    },
  ],
  dining: [
    {
      id: 'table',
      name: 'Dining table',
      level: 'essentials',
      items: ['table', 'tableGlass'],
      fallback: ['tableRound'],
      place: { kind: 'centre' },
    },
    {
      id: 'chairs',
      name: 'Dining chairs',
      level: 'essentials',
      items: ['chair', 'chairCushion', 'chairModernCushion'],
      place: { kind: 'around', of: 'table', gapMm: 100, sides: 'long' },
      count: 4,
    },
    {
      id: 'endChairs',
      name: 'Chairs at the ends',
      level: 'full',
      items: ['chair'],
      place: { kind: 'around', of: 'table', gapMm: 100, sides: 'ends' },
      count: 2,
    },
    {
      id: 'sideboard',
      name: 'Sideboard',
      level: 'full',
      items: ['sideTableDrawers'],
      place: { kind: 'wall', prefer: ['centred'] },
      walkwayMm: DRAWERS_WALKWAY,
    },
    {
      id: 'plant',
      name: 'Plant',
      level: 'full',
      items: ['pottedPlant'],
      place: { kind: 'wall', prefer: ['corner'] },
    },
  ],
  kitchen: [
    ...kitchenRun,
    {
      id: 'table',
      name: 'Kitchen table',
      level: 'full',
      items: ['tableRound'],
      place: { kind: 'centre' },
    },
    {
      id: 'chairs',
      name: 'Kitchen chairs',
      level: 'full',
      items: ['chair'],
      place: { kind: 'around', of: 'table', gapMm: 100, sides: 'long' },
      count: 2,
    },
  ],
  bathroom: [
    {
      id: 'bath',
      name: 'Bath',
      level: 'essentials',
      items: ['bathtub'],
      fallback: ['shower', 'showerRound'],
      place: { kind: 'wall', prefer: ['corner', 'awayFromDoor'] },
      walkwayMm: FIXTURE_WALKWAY,
    },
    {
      id: 'toilet',
      name: 'Toilet',
      level: 'essentials',
      items: ['toilet', 'toiletSquare'],
      place: { kind: 'wall', prefer: ['centred'] },
      walkwayMm: FIXTURE_WALKWAY,
    },
    {
      id: 'basin',
      name: 'Basin',
      level: 'essentials',
      items: ['bathroomSink', 'bathroomSinkSquare'],
      fallback: ['wallBasin'],
      place: { kind: 'wall', prefer: ['centred', 'nearDoor'] },
      walkwayMm: FIXTURE_WALKWAY,
    },
    {
      id: 'mirror',
      name: 'Mirror cabinet',
      level: 'full',
      items: ['bathroomCabinet', 'bathroomMirror'],
      place: { kind: 'above', of: 'basin' },
    },
    {
      id: 'towelRail',
      name: 'Towel rail',
      level: 'full',
      items: ['towelRail'],
      place: { kind: 'wall', prefer: ['nearDoor'] },
    },
    {
      id: 'bathMat',
      name: 'Bath mat',
      level: 'full',
      items: ['bathMat'],
      place: { kind: 'front', of: 'bath', gapMm: 50 },
    },
  ],
  office: [
    {
      id: 'desk',
      name: 'Desk',
      level: 'essentials',
      items: ['desk'],
      place: { kind: 'wall', prefer: ['centred', 'awayFromDoor'] },
    },
    {
      id: 'chair',
      name: 'Office chair',
      level: 'essentials',
      items: ['chairDesk'],
      place: { kind: 'front', of: 'desk', gapMm: 20 },
    },
    {
      id: 'shelves',
      name: 'Shelving unit',
      level: 'essentials',
      items: ['bookcaseClosed'],
      fallback: ['bookcaseClosedWide'],
      place: { kind: 'wall', prefer: ['corner'] },
    },
    {
      id: 'monitor',
      name: 'Monitor',
      level: 'full',
      items: ['computerScreen'],
      place: { kind: 'on', of: 'desk' },
    },
    {
      id: 'filing',
      name: 'Filing cabinet',
      level: 'full',
      items: ['filingCabinet'],
      place: { kind: 'beside', of: 'desk', gapMm: 50 },
      walkwayMm: DRAWERS_WALKWAY,
    },
    {
      id: 'floorLamp',
      name: 'Floor lamp',
      level: 'full',
      items: ['lampRoundFloor'],
      place: { kind: 'wall', prefer: ['corner'] },
    },
    {
      id: 'plant',
      name: 'Plant',
      level: 'full',
      items: ['pottedPlant'],
      place: { kind: 'wall', prefer: ['corner'] },
    },
  ],
  hallway: [
    {
      id: 'coats',
      name: 'Coat stand',
      level: 'essentials',
      items: ['coatRackStanding'],
      fallback: ['coatRack'],
      place: { kind: 'wall', prefer: ['nearDoor', 'corner'] },
    },
    {
      id: 'shoes',
      name: 'Shoe rack',
      level: 'essentials',
      items: ['shoeRack'],
      place: { kind: 'wall', prefer: ['nearDoor'] },
    },
    {
      id: 'console',
      name: 'Hall table',
      level: 'full',
      items: ['sideTableDrawers', 'sideTable'],
      place: { kind: 'wall', prefer: ['centred'] },
      walkwayMm: DRAWERS_WALKWAY,
    },
    {
      id: 'mirror',
      name: 'Mirror',
      level: 'full',
      items: ['roundMirror'],
      place: { kind: 'above', of: 'console' },
    },
    {
      id: 'runner',
      name: 'Runner rug',
      level: 'full',
      items: ['runnerRug'],
      place: { kind: 'centre' },
    },
    {
      id: 'doormat',
      name: 'Doormat',
      level: 'full',
      items: ['rugDoormat'],
      place: { kind: 'door' },
    },
    {
      id: 'vase',
      name: 'Floor vase',
      level: 'full',
      items: ['floorVase'],
      place: { kind: 'wall', prefer: ['corner'] },
    },
  ],
};
