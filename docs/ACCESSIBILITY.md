# Accessibility

Target: **WCAG 2.2 AA** for all non-3D UI (forms, navigation, dashboards, admin console), and a keyboard-operable planner (CLAUDE.md section 8). This page lists what is checked automatically, what was fixed in the Phase 8 pass, and the manual checks to repeat before a release.

## 1. Automated checks

**axe-core** (`@axe-core/playwright`) runs in the Playwright E2E suite with the tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa` and `wcag22aa` (`apps/web-e2e/src/support/axe.ts`). Every page below is checked at both the desktop (1280 px) and the mobile (Pixel 7) viewport, and any violation fails the test.

| Area | Pages and states | Spec |
|---|---|---|
| Public | Landing, privacy notice, not-found | `accessibility.spec.ts`, `foundations.spec.ts`, `privacy.spec.ts` |
| Sign-in | Login, register, forgot, check email, reset, confirm, change password, two-step code | `accessibility.spec.ts`, `auth.spec.ts`, `admin.setup.ts` |
| Workspace | Dashboard (empty and with projects), new-project dialog, project, room with photos, account, delete-account dialog | `accessibility.spec.ts`, `projects.spec.ts`, `privacy.spec.ts` |
| Admin console | Users, audit log, catalogue list and form, templates list and form, confirm dialogs | `accessibility.spec.ts`, `admin.spec.ts` |
| Planner (3D pages) | Room plan editor, design planner, compare view | `modelling.spec.ts`, `planner.spec.ts`, `designs.spec.ts` |
| Rooms from photos (Phase 9) | Photo tutorial dialog, room size and wall choice, photo check advice, review with unticked items | `photos.spec.ts` |
| Phase 10 | Room shape editor (wall list, "Add a recess or box-out", problems announced as alerts), review with a labelled box, planner item panel with Name and "Replace with another model"; the register page with the password tips | `photos.spec.ts`, `accessibility.spec.ts` |
| Phase 11 | Floor-plan editor's wall handles, opening ends and the door and window gallery; the planner's Room tab (typed size, dimension-line tool, Move inside, Tidy duplicates), walls moved with arrow keys and dimension lines removed with Delete in the plan view; the review's tappable plan, Remove buttons and Tick all / Untick all | `modelling.spec.ts`, `photos.spec.ts`, `planner.spec.ts` |

**Keyboard-only E2E** (`accessibility.spec.ts`, both viewports):
- The first Tab reaches the skip link, which shows a focus ring, moves focus to `<main>`, and stays on the current page.
- Sign in with the keyboard alone (Tab order, Enter submits).
- Reach "New project" by Tab, open it with Enter (focus moves into the dialog), close it with Escape (focus returns to the button), and create a project with Enter.
- The photo tutorial turns pages with the arrow keys as well as Back and Next (`photos.spec.ts`).

In the planner's Room tab, each wall in the plan view is a button: arrow keys along its normal move it 10 mm (100 mm with Shift), and the move and what furniture followed are announced. With the dimension-line tool on, each line is a button that Delete removes. On the photo review, the plan's items, doors and windows are buttons (Enter or Space) that pick their row, and every row has a Remove (or Put back) button named after the item, so nothing depends on dragging or on the small checkboxes alone.

**Removing with the keyboard (ADR-163).** On the plan, every wall, door, window, removed wall, item and stair is a button: Enter selects it and Delete (or Backspace) removes it, also while the focus is still on a tick box or menu of the toolbar, but never in a text field. A selected room lists its doors, windows and removed walls with a button each to select and to remove or put back, so nothing depends on finding them in 3D. A stair is added with its tile alone, and the button in a message is reached with Tab. Messages over the view are status regions, read out without taking the focus, and can be closed (`house.spec.ts` and `planner.spec.ts` remove and put back walls and add a stair, with axe on the wall bar and the message in the house).

Other keyboard E2E: the room plan editor's corners and walls are moved with arrow keys (`modelling.spec.ts`), and furniture is selected, turned, locked, deleted and restored with the keyboard (`planner.spec.ts`). A labelled box is renamed by typing in the item panel's Name field and pressing Enter, and replaced through a native `<select>` and a button, with both changes announced (`photos.spec.ts`, `planner.spec.ts`).

**Unit tests** cover landmarks and the skip link (`apps/web/src/app/app.spec.ts`), dialog focus and error announcement in the forms, and the planner's keyboard rules (`libs/planner/feature/src/lib/planner.spec.ts`).

**Lint.** `@angular-eslint/template` accessibility rules run in CI (`alt-text`, `label-has-associated-control`, `click-events-have-key-events`, `interactive-supports-focus` and others), so new templates can't drop labels or keyboard handlers.

## 2. Phase 8 fixes

- **Skip link on deep pages.** With `<base href="/">`, `href="#main"` resolves to `/#main`, so on any page other than the landing page the skip link navigated to the landing page. It now moves focus to `<main>` itself (the href stays for semantics). The earlier test only exercised the landing page, where the bug can't show.
- **Character key shortcuts (2.1.4).** The planner's single-letter shortcuts (`Q`/`E` turn, `L` lock) and the walkthrough's `W`/`A`/`S`/`D` were document-wide, so speech input or stray typing elsewhere on the page could change the selection. They now act only while focus is in the plan or 3D view, which is the criterion's "only active when the component has focus" option. The 3D view is focusable (Tab, or a click), with an inset focus ring. Delete, the arrow keys and Ctrl/⌘ shortcuts aren't character keys and keep working anywhere outside text fields. Every shortcut also has a button in the toolbar or the item panel.

## 3. Design-system guarantees

- Colour tokens meet AA contrast: text on the off-white background, muted text, the accent on buttons, and status badges (checked by axe on every page above).
- A visible focus ring on every interactive element (`:focus-visible`, `--sc-focus-ring`), never removed without a replacement.
- Motion is 150–250 ms and turned off under `prefers-reduced-motion` (tokens, dialogs, planner panels, catalogue).
- Dialogs are native `<dialog>` elements opened with `showModal()`: focus moves in, is trapped, Escape closes, and focus returns to the opener.
- Field errors and hints are linked to their inputs (`aria-describedby`, `aria-invalid`); form-level errors use `role="alert"`. Status changes (save state, upload progress, layout warnings) use live regions.
- Targets are at least 24 × 24 CSS px (2.5.8): buttons are 44 px tall (36 px in the small size), planner toolbar buttons 44 px, the photo tutorial's step dots 24 px around a 12 px dot.

## 4. The 3D views

A WebGL canvas can't be read by a screen reader, so every 3D task has a non-visual route:
- The 3D view has a text label describing how to use it, and the **plan view** draws the same design as SVG, with each item a labelled button (name, locked, needs attention).
- The **item panel** shows the selected item's name, size, position and angle as form fields, so everything a drag does can be typed.
- The **compare view** includes a table of differences between the two designs (ADR-100).
- Layout warnings are announced in a status region.

## 4a. Time limit (2.2.1)

The web app signs out after 10 minutes without activity (ADR-160). A minute before, an alert dialog takes the focus with Stay signed in selected, so one key extends the session, as often as needed. It is announced when it opens and again at 30 and 10 seconds; the visible countdown is hidden from screen readers. Reading with a screen reader's own cursor may not reach the page as activity, so the warning can come up while someone is reading.

## 5. Manual checks before a release

Automated tools catch about a third of WCAG issues. Repeat these on the release build and record the date and result in the release notes:

1. **Screen reader, web.** NVDA with Firefox or Chrome: register, confirm, sign in, create a project, upload a photo (consent dialog), open the planner, add an item from the catalogue, select it in the plan view, and save. Headings, labels, errors and status messages are read.
2. **Screen reader, Android.** TalkBack on the mobile app: sign in, the two-step code, the project list, a room, taking or choosing a photo, consent, and creating a room from photos (the tutorial, choosing the wall you face, "Turn right", Retake, the review's checkboxes and model choices).
3. **Rooms from photos, web.** NVDA: the tutorial's step and the dots are announced; the walls on the plan are also named in the wall lists; progress is announced ("Looking at photo 3 of 8"); each found item reads its number, name, wall and confidence.
4. **Keyboard, planner.** Without a mouse: switch views, add an item, focus it in the plan view, turn (`Q`/`E`), nudge (arrows), lock (`L`), delete, undo (Ctrl+Z); in the 3D view, Tab to it and walk with WASD.
5. **Zoom and reflow.** 200% browser zoom and a 320 CSS px wide window: no horizontal scrolling on the non-planner pages, no clipped text (1.4.4, 1.4.10). Text spacing override (1.4.12) on the forms.
6. **Reduced motion.** With the OS setting on, panels and dialogs appear without animation.
7. **Windows high-contrast / forced colours.** Focus rings, buttons and form borders stay visible.

## 6. Known limitations

- The 3D canvas itself has no accessible object model (by design: the plan view and item panel are the accessible equivalent, section 4).
- The mobile app (Ionic) has no automated axe run; Ionic components carry their own ARIA, and the manual TalkBack check covers it.
- Photo wall textures and renders are decorative in context (`alt=""` where a caption or heading says what they show).
