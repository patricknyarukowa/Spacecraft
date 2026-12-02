import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormControl, Validators } from '@angular/forms';
import { describe, expect, it } from 'vitest';
import { Alert } from '../alert/alert';
import { FormField, Input, RevealPassword, controlError } from './form-field';

@Component({
  imports: [FormField, Input, RevealPassword, Alert],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <sc-form-field label="Password" [hint]="hint()" [error]="error()">
      <input scInput #pw type="password" />
      <sc-reveal-password [for]="pw" />
    </sc-form-field>
    <sc-alert [tone]="tone()">Message</sc-alert>
  `,
})
class Host {
  readonly hint = signal<string | null>('At least 12 characters.');
  readonly error = signal<string | null>(null);
  readonly tone = signal<'info' | 'danger'>('info');
}

async function render() {
  const fixture = TestBed.createComponent(Host);
  await fixture.whenStable();
  const root = fixture.nativeElement as HTMLElement;
  return { fixture, root, input: root.querySelector('input') as HTMLInputElement };
}

describe('FormField', () => {
  it('links the label, hint and control', async () => {
    const { root, input } = await render();
    const label = root.querySelector('label') as HTMLLabelElement;
    const hint = root.querySelector('.sc-field__hint') as HTMLElement;

    expect(label.htmlFor).toBe(input.id);
    expect(input.getAttribute('aria-describedby')).toBe(hint.id);
    expect(input.hasAttribute('aria-invalid')).toBe(false);
  });

  it('announces errors with the field and marks it invalid', async () => {
    const { fixture, root, input } = await render();
    fixture.componentInstance.error.set('Too short.');
    await fixture.whenStable();

    const error = root.querySelector('.sc-field__error') as HTMLElement;
    expect(error.textContent).toContain('Too short.');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')?.split(' ')).toContain(error.id);
  });

  it('gives every field unique ids', async () => {
    const a = await render();
    const b = await render();
    expect(a.input.id).not.toBe(b.input.id);
  });

  it('reveals and hides the password', async () => {
    const { fixture, root, input } = await render();
    const button = root.querySelector('button') as HTMLButtonElement;
    expect(button.getAttribute('aria-pressed')).toBe('false');

    button.click();
    await fixture.whenStable();
    expect(input.type).toBe('text');
    expect(button.getAttribute('aria-label')).toBe('Hide password');

    button.click();
    await fixture.whenStable();
    expect(input.type).toBe('password');
  });

  it('uses role=alert only for errors', async () => {
    const { fixture, root } = await render();
    const alert = root.querySelector('sc-alert') as HTMLElement;
    expect(alert.getAttribute('role')).toBe('status');

    fixture.componentInstance.tone.set('danger');
    await fixture.whenStable();
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toContain('Error:');
  });
});

describe('controlError', () => {
  it('stays quiet until the field is touched or the form submitted', () => {
    const control = new FormControl('', Validators.required);
    expect(controlError(control, false)).toBeNull();
    expect(controlError(control, true)).toBe('This field is required.');
    control.markAsTouched();
    expect(controlError(control, false)).toBe('This field is required.');
  });

  it('formats length errors and prefers server messages', () => {
    const control = new FormControl('short', Validators.minLength(12));
    control.markAsTouched();
    expect(controlError(control, false)).toBe('Use at least 12 characters.');

    control.setErrors({
      minlength: { requiredLength: 12 },
      server: 'This password has appeared in a data breach.',
    });
    expect(controlError(control, false)).toBe('This password has appeared in a data breach.');
  });

  it('accepts custom messages and falls back for unknown errors', () => {
    const control = new FormControl('x');
    control.setErrors({ custom: true });
    expect(controlError(control, true)).toBe('Check this field.');
    expect(controlError(control, true, { custom: () => 'Nope.' })).toBe('Nope.');
    expect(controlError(null, true)).toBeNull();
  });
});
