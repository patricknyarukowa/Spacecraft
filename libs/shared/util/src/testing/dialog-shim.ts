/**
 * Test-only: jsdom has no `<dialog>` behaviour (showModal, close, returnValue, the close event). This adds the
 * minimum the components rely on. Import it from a test setup file; never from application code.
 */
export function installDialogShim(): void {
  const proto = globalThis.HTMLDialogElement?.prototype as
    (HTMLDialogElement & { __scShim?: true }) | undefined;
  if (!proto || typeof proto.showModal === 'function') {
    return;
  }
  const values = new WeakMap<HTMLDialogElement, string>();
  Object.defineProperty(proto, 'returnValue', {
    configurable: true,
    get(this: HTMLDialogElement) {
      return values.get(this) ?? '';
    },
    set(this: HTMLDialogElement, value: string) {
      values.set(this, String(value));
    },
  });
  Object.defineProperty(proto, 'open', {
    configurable: true,
    get(this: HTMLDialogElement) {
      return this.hasAttribute('open');
    },
    set(this: HTMLDialogElement, value: boolean) {
      this.toggleAttribute('open', value);
    },
  });
  proto.show = function (this: HTMLDialogElement) {
    this.open = true;
  };
  proto.showModal = function (this: HTMLDialogElement) {
    this.open = true;
  };
  proto.close = function (this: HTMLDialogElement, value?: string) {
    if (!this.open) {
      return;
    }
    if (value !== undefined) {
      this.returnValue = value;
    }
    this.open = false;
    this.dispatchEvent(new Event('close'));
  };
}
