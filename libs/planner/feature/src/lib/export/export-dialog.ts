import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { Alert, Button } from '@spacecraft/shared/ui';
import { IMAGE_SAVER } from '../image-export';
import {
  EXPORT_FORMATS,
  type ExportFormat,
  type ExportGroup,
  type ExportPart,
  exportParts,
  type ExportSource,
} from './export-content';

const FORMATS: Record<ExportFormat, { name: string; hint: string }> = {
  pdf: { name: 'PDF', hint: 'One document. Plans are on A3 pages and print to scale.' },
  word: { name: 'Word', hint: 'One document you can change. Plans are on A4 pages and print to scale.' },
  images: { name: 'Images', hint: 'PNG pictures. More than one comes in a ZIP file.' },
};
const GROUPS: readonly ExportGroup[] = ['Outside', 'Inside', 'Plans'];

/**
 * Export project (PLAN section 27, ADR-168): choose PDF, Word or images and what goes in, then the file is made on this
 * device and downloaded, or handed to the share sheet on Android. Open it with {@link open}.
 */
@Component({
  selector: 'sc-export-dialog',
  imports: [Alert, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    .formats {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(8.5rem, 1fr));
      gap: var(--sc-space-3);
    }
    fieldset {
      min-width: 0;
      margin: 0;
      padding: 0;
      border: 0;
    }
    legend {
      padding: 0;
      margin-bottom: var(--sc-space-2);
      font-weight: 600;
    }
    label {
      display: flex;
      align-items: flex-start;
      gap: var(--sc-space-2);
      min-height: 1.75rem;
      cursor: pointer;
    }
    .format {
      padding: var(--sc-space-3);
      border: var(--sc-border-width) solid var(--sc-color-border);
      border-radius: var(--sc-radius-md);
      font-weight: 600;
    }
    .format:has(:checked) {
      border-color: var(--sc-color-accent-strong);
      background: color-mix(in srgb, var(--sc-color-accent) 12%, transparent);
    }
    input {
      flex: none;
      width: 1.1rem;
      height: 1.1rem;
      margin-top: 0.2rem;
      accent-color: var(--sc-color-accent-strong);
    }
    .parts {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(13rem, 1fr));
      gap: var(--sc-space-1) var(--sc-space-4);
    }
    label span {
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .hint {
      color: var(--sc-color-text-muted);
    }
  `,
  template: `
    <dialog
      #dialog
      class="sc-dialog--wide"
      aria-labelledby="sc-export-title"
      (cancel)="stop()"
      (close)="onClosed()"
    >
      @if (source()) {
        <form class="sc-dialog__body" (submit)="$event.preventDefault(); run()">
          <h2 id="sc-export-title">Export project</h2>

          <fieldset [disabled]="busy()">
            <legend>Save as</legend>
            <div class="formats">
              @for (f of formats; track f) {
                <label class="format">
                  <input
                    type="radio"
                    name="sc-export-format"
                    [checked]="format() === f"
                    (change)="format.set(f)"
                  />
                  <span>{{ names[f].name }}</span>
                </label>
              }
            </div>
            <p class="hint" aria-live="polite">{{ names[format()].hint }}</p>
          </fieldset>

          @for (g of groups(); track g.name) {
            <fieldset [disabled]="busy()">
              <legend>{{ g.name }}</legend>
              <div class="parts">
                @for (p of g.parts; track p.id) {
                  <label>
                    <input
                      type="checkbox"
                      [checked]="chosen().has(p.id)"
                      [attr.data-export-part]="p.id"
                      (change)="toggle(p.id)"
                    />
                    <span>{{ p.name }}</span>
                  </label>
                }
              </div>
              @if (g.name === 'Plans' && plansChosen()) {
                <label>
                  <input type="checkbox" [checked]="furniture()" (change)="furniture.set(!furniture())" />
                  <span>Show furniture on the plans</span>
                </label>
              }
            </fieldset>
          }

          @if (error(); as message) {
            <sc-alert tone="danger">{{ message }}</sc-alert>
          }
          <p class="hint" role="status" data-testid="export-progress">{{ progress() }}</p>

          <div class="sc-dialog__actions">
            <button scButton type="submit" [disabled]="busy() || chosen().size === 0">
              {{ busy() ? 'Exporting…' : 'Export' }}
            </button>
            <button scButton="ghost" type="button" (click)="cancel()">Cancel</button>
          </div>
        </form>
      }
    </dialog>
  `,
})
export class ExportDialog {
  /** The file was saved or shared: a sentence for the editor to announce. */
  readonly finished = output<string>();

  private readonly saver = inject(IMAGE_SAVER);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  protected readonly formats = EXPORT_FORMATS;
  protected readonly names = FORMATS;
  protected readonly source = signal<ExportSource | null>(null);
  protected readonly format = signal<ExportFormat>('pdf');
  protected readonly chosen = signal<ReadonlySet<string>>(new Set());
  protected readonly furniture = signal(true);
  protected readonly busy = signal(false);
  protected readonly progress = signal('');
  protected readonly error = signal('');
  private work: AbortController | null = null;

  private readonly parts = computed<ExportPart[]>(() => {
    const source = this.source();
    return source ? exportParts(source) : [];
  });
  protected readonly groups = computed(() =>
    GROUPS.map((name) => ({ name, parts: this.parts().filter((p) => p.group === name) })).filter(
      (g) => g.parts.length > 0,
    ),
  );
  protected readonly plansChosen = computed(() =>
    this.parts().some((p) => p.group === 'Plans' && this.chosen().has(p.id)),
  );

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stop());
  }

  /** Opens for this version, with the usual parts ticked. */
  open(source: ExportSource): void {
    this.source.set(source);
    this.chosen.set(new Set(this.parts().flatMap((p) => (p.chosen ? [p.id] : []))));
    this.error.set('');
    this.progress.set('');
    this.dialog().nativeElement.showModal();
  }

  protected toggle(id: string): void {
    const next = new Set(this.chosen());
    if (!next.delete(id)) next.add(id);
    this.chosen.set(next);
  }

  protected async run(): Promise<void> {
    const source = this.source();
    if (!source || this.busy() || this.chosen().size === 0) return;
    const work = new AbortController();
    this.work = work;
    this.busy.set(true);
    this.error.set('');
    this.progress.set('Getting ready…');
    try {
      const { exportProject } = await import('./project-export');
      const result = await exportProject({
        source,
        format: this.format(),
        parts: this.parts().filter((p) => this.chosen().has(p.id)),
        showFurniture: this.furniture(),
        progress: (message) => !work.signal.aborted && this.progress.set(message),
        signal: work.signal,
      });
      work.signal.throwIfAborted();
      const saved = await this.saver.save(result.file, result.name);
      if (work.signal.aborted) return;
      if (saved === 'cancelled') {
        this.progress.set('Not shared.');
        return;
      }
      if (result.picturesMissing) {
        // Kept open: the file is there, but it isn't everything that was asked for.
        this.progress.set('');
        this.error.set('Exported without the 3D pictures: this device can’t draw in 3D.');
        return;
      }
      this.dialog().nativeElement.close();
      this.finished.emit(`Exported ${result.name}.`);
    } catch {
      if (!work.signal.aborted) {
        this.progress.set('');
        this.error.set('The project could not be exported. Please try again.');
      }
    } finally {
      if (this.work === work) {
        this.work = null;
        this.busy.set(false);
      }
    }
  }

  protected cancel(): void {
    this.stop();
    this.dialog().nativeElement.close();
  }

  /** Gives up on an export being made; what it has done so far is thrown away. */
  protected stop(): void {
    this.work?.abort();
    this.work = null;
    this.busy.set(false);
  }

  protected onClosed(): void {
    this.stop();
    this.source.set(null);
  }
}
