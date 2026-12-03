import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { editableLength, formatLength, parseLength, type LengthUnits } from '@spacecraft/planner/engine';
import { FormField, Input } from '@spacecraft/shared/ui';

/**
 * A length typed in the user's units ("3.6", "360 cm", "12' 4\""). The value is committed on Enter or blur, and
 * only when it parses and lies within `min`..`max`; otherwise the field explains what it accepts.
 */
@Component({
  selector: 'sc-length-field',
  imports: [FormField, Input],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <sc-form-field [label]="label()" [hint]="hint()" [error]="error()">
      <input
        scInput
        type="text"
        inputmode="decimal"
        autocomplete="off"
        spellcheck="false"
        [value]="text()"
        (input)="onInput($event)"
        (keydown.enter)="commit()"
        (blur)="commit()"
      />
    </sc-form-field>
  `,
})
export class LengthField {
  readonly label = input.required<string>();
  readonly valueMm = input.required<number>();
  readonly units = input<LengthUnits>('metric');
  readonly minMm = input(0);
  readonly maxMm = input(100_000);

  readonly committed = output<number>();

  protected readonly text = signal('');
  protected readonly error = signal<string | null>(null);
  protected readonly hint = computed(() =>
    this.units() === 'metric' ? 'In metres, or add cm or mm.' : `In feet and inches, e.g. 12' 4".`,
  );

  constructor() {
    // Show the current value whenever it (or the units) change from outside.
    effect(() => {
      const text = editableLength(this.valueMm(), this.units());
      untracked(() => {
        this.text.set(text);
        this.error.set(null);
      });
    });
  }

  protected onInput(event: Event): void {
    this.text.set((event.target as HTMLInputElement).value);
  }

  protected commit(): void {
    const mm = parseLength(this.text(), this.units());
    if (mm === null) {
      this.error.set('Enter a length, like ' + (this.units() === 'metric' ? '3.6 or 360 cm.' : `12' 4".`));
      return;
    }
    if (mm < this.minMm() || mm > this.maxMm()) {
      this.error.set(
        `Enter between ${formatLength(this.minMm(), this.units())} and ${formatLength(this.maxMm(), this.units())}.`,
      );
      return;
    }
    this.error.set(null);
    if (mm !== this.valueMm()) {
      this.committed.emit(mm);
    } else {
      this.text.set(editableLength(mm, this.units()));
    }
  }
}
