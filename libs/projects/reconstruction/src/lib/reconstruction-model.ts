import type {
  AcceptReconstructionRequest,
  CheckAdvice,
  Proposal,
  ProposedItem,
  ProposedOpening,
  ReconstructionStatus,
  RoomGeometry,
} from '@spacecraft/shared/models';

/** Where accepted furniture goes (the server's AcceptTargets). */
export type AcceptTarget = 'current' | 'replace-current' | 'new-design';

/** Statuses while the server is still working; the store polls only these. */
export const RUNNING_STATUSES: readonly ReconstructionStatus[] = [
  'queued',
  'checking',
  'buildQueued',
  'building',
];

/** Statuses waiting for the user. */
export const WAITING_STATUSES: readonly ReconstructionStatus[] = ['needsAttention', 'proposed'];

export const isRunning = (status: ReconstructionStatus): boolean => RUNNING_STATUSES.includes(status);

/** Walls named as the planner does: "Wall 1", "Wall 2"... in the plan's order. */
export function wallLabels(geometry: RoomGeometry): ReadonlyMap<string, string> {
  return new Map(geometry.walls.map((w, i) => [w.id, `Wall ${i + 1}`]));
}

/** The review's choices: which items are kept (with the model chosen) and which doors and windows. */
export interface ReviewChoices {
  /** Item id -> chosen catalogue item id; items not in the map are removed. */
  readonly items: ReadonlyMap<string, string>;
  readonly openings: ReadonlySet<string>;
}

/** Starting choices: suggested items with their first model, and the suggested doors and windows. */
export function initialChoices(proposal: Proposal): ReviewChoices {
  return {
    items: new Map(proposal.items.filter((i) => i.suggested).map((i) => [i.id, i.catalogueItemId])),
    openings: new Set(proposal.openings.filter((o) => o.suggested).map((o) => o.id)),
  };
}

export function toggleItem(choices: ReviewChoices, item: ProposedItem, keep: boolean): ReviewChoices {
  const items = new Map(choices.items);
  if (keep) items.set(item.id, items.get(item.id) ?? item.catalogueItemId);
  else items.delete(item.id);
  return { ...choices, items };
}

/** Swaps an item to one of its suggested models (keeping it). Other ids are ignored. */
export function swapItem(choices: ReviewChoices, item: ProposedItem, catalogueItemId: string): ReviewChoices {
  if (catalogueItemId !== item.catalogueItemId && !item.alternatives.includes(catalogueItemId))
    return choices;
  return { ...choices, items: new Map(choices.items).set(item.id, catalogueItemId) };
}

export function toggleOpening(choices: ReviewChoices, id: string, keep: boolean): ReviewChoices {
  const openings = new Set(choices.openings);
  if (keep) openings.add(id);
  else openings.delete(id);
  return { ...choices, openings };
}

/** Ticks or unticks a whole group of the review (ADR-125): every item (keeping chosen models), or every opening. */
export function setGroup(
  choices: ReviewChoices,
  proposal: Proposal,
  group: 'items' | 'openings',
  keep: boolean,
): ReviewChoices {
  if (group === 'openings') {
    return { ...choices, openings: new Set(keep ? proposal.openings.map((o) => o.id) : []) };
  }
  if (!keep) return { ...choices, items: new Map() };
  return {
    ...choices,
    items: new Map(proposal.items.map((i) => [i.id, choices.items.get(i.id) ?? i.catalogueItemId])),
  };
}

/**
 * The part of a photo a crop shows (ADR-125): the found box with a margin of a fifth of its size for context,
 * kept inside the photo, as fractions of the photo's width and height.
 */
export function cropRegion(box: { x: number; y: number; w: number; h: number }): {
  x: number;
  y: number;
  w: number;
  h: number;
} {
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  const x0 = clamp(box.x - box.w * 0.2);
  const y0 = clamp(box.y - box.h * 0.2);
  const x1 = clamp(box.x + box.w * 1.2);
  const y1 = clamp(box.y + box.h * 1.2);
  return { x: x0, y: y0, w: Math.max(x1 - x0, 0.01), h: Math.max(y1 - y0, 0.01) };
}

export function acceptRequest(
  proposal: Proposal,
  choices: ReviewChoices,
  target: AcceptTarget,
): AcceptReconstructionRequest {
  return {
    items: proposal.items
      .filter((i) => choices.items.has(i.id))
      .map((i) => ({ id: i.id, catalogueItemId: choices.items.get(i.id) as string })),
    openingIds: proposal.openings.filter((o) => choices.openings.has(o.id)).map((o) => o.id),
    target,
  };
}

/** How sure the detection was, in words (scores are the model's, 0..1). */
export function confidence(score: number): 'High' | 'Medium' | 'Low' {
  return score >= 0.55 ? 'High' : score >= 0.4 ? 'Medium' : 'Low';
}

/** Detection labels in plain words ("washbasin" reads fine; a few need help). */
export function labelText(label: string): string {
  const special: Record<string, string> = { television: 'TV', 'tv stand': 'TV stand' };
  return special[label] ?? label.charAt(0).toUpperCase() + label.slice(1);
}

/** A found item's name in the review: a labelled box says so, "Suitcase (box)" (ADR-119). */
export function itemTitle(item: Pick<ProposedItem, 'label' | 'isBox'>): string {
  return item.isBox ? `${labelText(item.label)} (box)` : labelText(item.label);
}

/** A found door or window's name in the review; one worked out from curtains says so (ADR-124). */
export function openingTitle(opening: Pick<ProposedOpening, 'type' | 'behindCurtains'>): string {
  if (opening.type === 'door') return 'Door';
  return opening.behindCurtains ? 'Window behind curtains' : 'Window';
}

/** The review's note under a window worked out from curtains. */
export const CURTAINS_NOTE =
  'No window was seen, but curtains hang here. Tick it if there is a window behind them; you can set its size in the floor-plan editor.';

/** The review's note under a labelled box. */
export const BOX_NOTE =
  'Nothing in the catalogue looks like this, so it becomes a box at the size seen in the photo. In the planner you can rename it or replace it with a model.';

/** Context for advice texts: photo numbers as the user saw them, and wall names. */
export interface AdviceContext {
  readonly photoNumber: (photoId: string) => number | null;
  readonly wallLabel: (wallId: string) => string;
}

/** One sentence per advice code (PLAN section 15.3), naming the photo or wall. Unknown codes get a general sentence. */
export function adviceText(advice: CheckAdvice, context: AdviceContext): string {
  const n = advice.photoId ? context.photoNumber(advice.photoId) : null;
  const photo = n ? `Photo ${n}` : 'A photo';
  const wall = advice.wallId ? context.wallLabel(advice.wallId) : 'a wall';
  switch (advice.code) {
    case 'photo_blurry':
      return `${photo} is blurry. Hold the phone still, or retake it in better light.`;
    case 'photo_too_dark':
      return `${photo} is too dark. Turn the lights on and open the curtains, then retake it.`;
    case 'photo_too_bright':
      return `${photo} is too bright. Avoid pointing at a sunny window, then retake it.`;
    case 'photo_too_small':
      return `${photo} is small. Use the original file, not one sent through a messaging app.`;
    case 'photo_tilted':
      return `${photo} is tilted. Hold the phone level and retake it.`;
    case 'photo_unreadable':
      return `${photo} couldn't be read. Replace it with another photo.`;
    case 'wall_without_photo':
      return `No usable photo shows ${wall}. Add one so its furniture can be found.`;
    case 'no_usable_photos':
      return 'None of these photos can be used. Add or retake photos before building.';
    default:
      return `${photo} may give a poor result.`;
  }
}

/** What the progress line says for a running job. */
export function progressText(step: string | null | undefined, done: number, total: number): string {
  switch (step) {
    case 'checking':
      return `Checking photo ${Math.min(done + 1, total)} of ${total}`;
    case 'detecting':
      return `Looking at photo ${Math.min(done + 1, total)} of ${total}`;
    case 'matching':
      return 'Matching furniture to the catalogue';
    default:
      return 'Waiting to start';
  }
}

/** The server's error codes for photo jobs, in words the apps can show as they are. */
export const JOB_ERROR_TEXT: Readonly<Record<string, string>> = {
  timeout: 'Finding furniture took too long. Try again with fewer photos.',
  worker_lost: 'Something went wrong on our side. Please try again.',
  internal_error: 'Something went wrong on our side. Please try again.',
};
