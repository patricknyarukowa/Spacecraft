/** Delete, or Backspace, which is where a Mac's delete key is. `key` is lower case. */
export const isDeleteKey = (key: string): boolean => key === 'delete' || key === 'backspace';

/** Controls that take a key press for themselves but have no text that Delete could edit. */
const NO_TEXT = /^(checkbox|radio|button|submit|reset|range|color|file)$/;

/**
 * Whether a key pressed here belongs to the control it was pressed in, not to the planner. Delete and Backspace are the
 * planner's wherever there is no text to edit: a tick box in the toolbar keeps the focus after a click, and Delete then
 * did nothing to the selected door.
 */
export function keyBelongsToControl(target: EventTarget | null, key: string): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest('dialog, [contenteditable]')) return true;
  if (!/^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) return false;
  if (!isDeleteKey(key)) return true;
  return !(target.tagName === 'SELECT' || (target instanceof HTMLInputElement && NO_TEXT.test(target.type)));
}
