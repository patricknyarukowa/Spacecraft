import { ChangeDetectionStrategy, Component, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { ConfirmDialog } from './confirm-dialog';

@Component({
  imports: [ConfirmDialog],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<sc-confirm-dialog heading="Deactivate account?" confirmLabel="Deactivate" tone="danger">
    <p>They are signed out at once.</p>
  </sc-confirm-dialog>`,
})
class Host {
  readonly confirm = viewChild.required(ConfirmDialog);
}

async function render() {
  const fixture = TestBed.createComponent(Host);
  await fixture.whenStable();
  const root = fixture.nativeElement as HTMLElement;
  const dialog = root.querySelector('dialog') as HTMLDialogElement;
  const [confirm, cancel] = Array.from(dialog.querySelectorAll('button')) as HTMLButtonElement[];
  return { fixture, dialog, confirm, cancel };
}

describe('ConfirmDialog', () => {
  it('is labelled by its heading and described by its body', async () => {
    const { dialog } = await render();
    const heading = dialog.querySelector('h2') as HTMLElement;
    const body = dialog.querySelector('.confirm__body') as HTMLElement;

    expect(dialog.getAttribute('aria-labelledby')).toBe(heading.id);
    expect(dialog.getAttribute('aria-describedby')).toBe(body.id);
    expect(body.textContent).toContain('signed out at once');
  });

  it('resolves true only when confirmed', async () => {
    const { fixture, dialog, confirm } = await render();

    const answer = fixture.componentInstance.confirm().ask();
    expect(dialog.open).toBe(true);
    confirm.click();

    await expect(answer).resolves.toBe(true);
    expect(dialog.open).toBe(false);
  });

  it('resolves false on cancel, Esc, or a second ask', async () => {
    const { fixture, dialog, cancel } = await render();
    const confirmDialog = fixture.componentInstance.confirm();

    const cancelled = confirmDialog.ask();
    cancel.click();
    await expect(cancelled).resolves.toBe(false);

    const escaped = confirmDialog.ask();
    dialog.close(); // what the browser does on Esc: returnValue stays empty
    await expect(escaped).resolves.toBe(false);

    const superseded = confirmDialog.ask();
    const latest = confirmDialog.ask();
    await expect(superseded).resolves.toBe(false);
    dialog.close('confirm');
    await expect(latest).resolves.toBe(true);
  });

  it('starts on Cancel and styles the confirm button by tone', async () => {
    const { confirm, cancel } = await render();

    expect(cancel.hasAttribute('autofocus')).toBe(true);
    expect(confirm.classList).toContain('sc-button--danger');
  });
});
