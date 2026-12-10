/** Which drawing a tutorial step shows (see TutorialArtComponent). */
export type TutorialArt =
  | 'lights'
  | 'phone-level'
  | 'whole-wall'
  | 'foreground'
  | 'turn'
  | 'door-window'
  | 'measure'
  | 'good-poor'
  | 'original-file'
  | 'no-panorama'
  | 'assign-walls';

export interface TutorialStep {
  readonly art: TutorialArt;
  readonly title: string;
  readonly text: string;
  /** Describes the drawing for screen readers. */
  readonly alt: string;
}

export type TutorialKind = 'android' | 'web';

/**
 * How to take or choose photos for a 3D room (PLAN section 15.5). Android shows how to take them with the guided
 * camera; the web shows which photos to choose. Content only: each app shows it in its own dialog.
 */
export const TUTORIAL_STEPS: Readonly<Record<TutorialKind, readonly TutorialStep[]>> = {
  android: [
    {
      art: 'lights',
      title: 'Lights on, curtains open',
      text: 'A bright, evenly lit room gives sharp photos. Switch on the lights and open the curtains.',
      alt: 'A room with a ceiling light switched on and open curtains.',
    },
    {
      art: 'phone-level',
      title: 'Hold the phone sideways and level',
      text: 'Hold it at chest height, straight up and down, not tilted towards the floor or ceiling.',
      alt: 'A phone held sideways at chest height with a level line across it.',
    },
    {
      art: 'whole-wall',
      title: 'Photograph the whole wall',
      text: 'Stand with your back to the opposite wall so the floor and ceiling are in the picture. In a small room, stand in the doorway or a corner and use the 0.5× lens.',
      alt: 'A person standing against one wall photographing the whole opposite wall, floor to ceiling.',
    },
    {
      art: 'foreground',
      title: 'Keep the bottom of the photo clear',
      text: "Don't let the bed or a table fill the bottom of the photo. Step to one side if you need to.",
      alt: 'A photo frame where a bed covers the lower half, crossed out, next to a clear one.',
    },
    {
      art: 'turn',
      title: 'Turn right for the next wall',
      text: 'After each photo, turn right to the next wall until every wall has a photo.',
      alt: 'A floor plan with an arrow turning clockwise from wall to wall.',
    },
    {
      art: 'door-window',
      title: 'Then the door and windows',
      text: 'Add a photo of the door and of each window, so they go in the right place.',
      alt: 'A door and a window, each inside a camera frame.',
    },
    {
      art: 'measure',
      title: 'Measure the length and width',
      text: 'Finally measure the room from wall to wall both ways. The photos give the layout; your measurements give the size.',
      alt: 'A tape measure stretched across a floor plan between two walls.',
    },
  ],
  web: [
    {
      art: 'good-poor',
      title: 'Whole walls, not close-ups',
      text: 'Choose photos that each show a whole wall with some floor and ceiling. Close-ups of one corner or piece of furniture help less.',
      alt: 'A photo of a whole wall marked good, next to a close-up of a chair marked poor.',
    },
    {
      art: 'original-file',
      title: 'Use the original files',
      text: 'Photos sent through messaging apps are shrunk. Copy them from the phone or its cloud backup instead.',
      alt: 'A large photo file from a phone next to a smaller copy from a chat app, crossed out.',
    },
    {
      art: 'no-panorama',
      title: 'No filters or panoramas',
      text: 'Ordinary photos from the same visit work best. Panoramas, wide filters and edited photos confuse the analysis.',
      alt: 'A long stretched panorama photo, crossed out.',
    },
    {
      art: 'assign-walls',
      title: 'Choose each photo’s wall, then measure',
      text: 'Tell Spacecraft which wall each photo mainly shows, and enter the room’s length and width.',
      alt: 'Photos linked by lines to the walls of a floor plan, with the length and width marked.',
    },
  ],
};

/** Local preference key: the tutorial opens by itself until the user dismisses it or builds a room (§15.5). */
export const TUTORIAL_SEEN_KEY = 'spacecraft.photoTutorialSeen';

/*
 * The only browser-storage value the app writes (PLAN section 15.5, listed in the privacy notice): "1" once the person
 * has built a room from photos or asked not to see the tutorial again. It holds no personal data and no tokens, which
 * is why it is the one reviewed exception to the localStorage ban. Blocked storage means the tutorial simply shows.
 */

/** True until the person has built a room from photos or ticked "Don't show this again". */
export function shouldShowTutorial(): boolean {
  try {
    // eslint-disable-next-line no-restricted-globals -- non-personal UI preference, see the note above
    return localStorage.getItem(TUTORIAL_SEEN_KEY) !== '1';
  } catch {
    return true;
  }
}

/** Remembers (or forgets) that the tutorial need not open by itself. */
export function rememberTutorialSeen(seen: boolean): void {
  try {
    // eslint-disable-next-line no-restricted-globals -- non-personal UI preference, see the note above
    if (seen) localStorage.setItem(TUTORIAL_SEEN_KEY, '1');
    // eslint-disable-next-line no-restricted-globals -- as above
    else localStorage.removeItem(TUTORIAL_SEEN_KEY);
  } catch {
    // Storage blocked: the tutorial opens again next time.
  }
}
