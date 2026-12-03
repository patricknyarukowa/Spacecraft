import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { LucideColumns2, LucideCopy, LucidePencil, LucidePlus, LucideTrash2 } from '@lucide/angular';
import {
  DESIGN_NAME_MAX_LENGTH,
  MAX_DESIGNS_PER_ROOM,
  ProjectsApi,
  RoomDesignsStore,
} from '@spacecraft/projects/state';
import type { DesignSummary, RoomResponse } from '@spacecraft/shared/models';
import { Alert, Button, ConfirmDialog, FormField, Input, controlError } from '@spacecraft/shared/ui';

/**
 * The room page's designs (Phase 7): the current state and proposals as cards with their latest render, to open,
 * rename, copy, compare or delete, and a dialog for a new design (a copy of one, or the empty room).
 */
@Component({
  selector: 'sc-room-designs',
  imports: [
    DatePipe,
    ReactiveFormsModule,
    RouterLink,
    Alert,
    Button,
    ConfirmDialog,
    FormField,
    Input,
    LucideColumns2,
    LucideCopy,
    LucidePencil,
    LucidePlus,
    LucideTrash2,
  ],
  providers: [RoomDesignsStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./projects-page.scss', './room-designs.scss'],
  template: `
    <section class="designs" aria-labelledby="designs-title">
      <div class="designs__head">
        <div>
          <h2 id="designs-title">Designs</h2>
          <p class="sc-muted">
            “Current state” is the room as it is today. Try ideas in proposals and compare them.
          </p>
        </div>
        <div class="designs__actions">
          @if (comparePair(); as pair) {
            <a scButton="secondary" [routerLink]="['/app/compare']" [queryParams]="pair">
              <svg lucideColumns2 aria-hidden="true"></svg> Compare
            </a>
          }
          <button scButton type="button" [disabled]="store.atLimit() || store.busy()" (click)="openNew()">
            <svg lucidePlus aria-hidden="true"></svg> New design
          </button>
        </div>
      </div>

      @if (store.error() && !dialogOpen()) {
        <sc-alert tone="danger">{{ store.error() }}</sc-alert>
      }
      @if (store.atLimit()) {
        <p class="sc-muted small">This room has {{ maxDesigns }} designs, the most it can have.</p>
      }
      @if (notice(); as notice) {
        <p class="sc-visually-hidden" role="status">{{ notice }}</p>
      }

      @if (store.loading() && store.designs().length === 0) {
        <p class="sc-muted" role="status">Loading designs…</p>
      } @else {
        <ul class="grid" aria-label="Designs">
          @for (d of store.designs(); track d.id) {
            <li class="card">
              <a class="card__media" tabindex="-1" aria-hidden="true" [routerLink]="['/app/designs', d.id]">
                @if (thumbnail(d); as src) {
                  <img
                    [src]="src"
                    alt=""
                    loading="lazy"
                    decoding="async"
                    width="512"
                    height="320"
                    (error)="thumbnailFailed(d.id)"
                  />
                } @else {
                  <span class="card__placeholder">No preview yet</span>
                }
              </a>
              <div class="card__body">
                <h3 class="card__name">
                  <a [routerLink]="['/app/designs', d.id]">{{ d.name }}</a>
                </h3>
                <p class="sc-muted small">
                  @if (d.isCurrentState) {
                    <span class="badge">As it is</span>
                  }
                  {{ d.itemCount }} {{ d.itemCount === 1 ? 'item' : 'items' }} · edited
                  {{ d.updatedAt | date: 'mediumDate' }}
                </p>
                <div class="card__actions">
                  <button
                    class="icon-button"
                    type="button"
                    [attr.aria-label]="'Rename ' + d.name"
                    title="Rename"
                    [disabled]="store.busy()"
                    (click)="openRename(d)"
                  >
                    <svg lucidePencil aria-hidden="true"></svg>
                  </button>
                  <button
                    class="icon-button"
                    type="button"
                    [attr.aria-label]="'Make a copy of ' + d.name"
                    title="Make a copy"
                    [disabled]="store.busy() || store.atLimit()"
                    (click)="openNew(d)"
                  >
                    <svg lucideCopy aria-hidden="true"></svg>
                  </button>
                  @if (!d.isCurrentState && store.current(); as current) {
                    <a
                      class="icon-button"
                      [attr.aria-label]="'Compare ' + d.name + ' with ' + current.name"
                      title="Compare with the current state"
                      [routerLink]="['/app/compare']"
                      [queryParams]="{ a: current.id, b: d.id }"
                    >
                      <svg lucideColumns2 aria-hidden="true"></svg>
                    </a>
                    <button
                      class="icon-button"
                      type="button"
                      [attr.aria-label]="'Delete ' + d.name"
                      title="Delete"
                      [disabled]="store.busy()"
                      (click)="remove(d)"
                    >
                      <svg lucideTrash2 aria-hidden="true"></svg>
                    </button>
                  }
                </div>
              </div>
            </li>
          }
        </ul>
      }
    </section>

    <dialog #nameDialog aria-labelledby="design-dialog-title" (close)="onDialogClosed()">
      <form class="sc-dialog__body sc-form" [formGroup]="form" (ngSubmit)="submit()" novalidate>
        <h2 id="design-dialog-title">{{ renaming() ? 'Rename design' : 'New design' }}</h2>
        @if (store.error()) {
          <sc-alert tone="danger">{{ store.error() }}</sc-alert>
        }
        <sc-form-field label="Name" [error]="error(form.controls.name)">
          <input scInput type="text" formControlName="name" [maxlength]="nameMax" autocomplete="off" />
        </sc-form-field>
        @if (!renaming()) {
          <sc-form-field label="Start from">
            <select scInput formControlName="from">
              @for (d of store.designs(); track d.id) {
                <option [value]="d.id">A copy of {{ d.name }}</option>
              }
              <option value="">The empty room (no furniture, default finishes)</option>
            </select>
          </sc-form-field>
        }
        <div class="sc-dialog__actions">
          <button scButton type="submit" [disabled]="store.busy()">
            {{ store.busy() ? 'Saving…' : renaming() ? 'Save' : 'Create design' }}
          </button>
          <button scButton="ghost" type="button" (click)="nameDialog.close()">Cancel</button>
        </div>
      </form>
    </dialog>

    <sc-confirm-dialog
      #confirmDelete
      heading="Delete this design?"
      confirmLabel="Delete design"
      tone="danger"
    >
      <p>“{{ deleting()?.name }}” and its preview are deleted permanently. This cannot be undone.</p>
    </sc-confirm-dialog>
  `,
})
export class RoomDesigns {
  readonly room = input.required<RoomResponse>();

  protected readonly store = inject(RoomDesignsStore);
  private readonly api = inject(ProjectsApi);
  private readonly router = inject(Router);
  private readonly nameDialog = viewChild.required<ElementRef<HTMLDialogElement>>('nameDialog');
  private readonly confirmDelete = viewChild.required<ConfirmDialog>('confirmDelete');

  protected readonly maxDesigns = MAX_DESIGNS_PER_ROOM;
  protected readonly nameMax = DESIGN_NAME_MAX_LENGTH;
  protected readonly renaming = signal<DesignSummary | null>(null);
  protected readonly deleting = signal<DesignSummary | null>(null);
  protected readonly dialogOpen = signal(false);
  protected readonly submitted = signal(false);
  protected readonly notice = signal<string | null>(null);
  private readonly broken = signal<ReadonlySet<string>>(new Set());

  protected readonly form = new FormGroup({
    name: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(DESIGN_NAME_MAX_LENGTH)],
    }),
    from: new FormControl('', { nonNullable: true }),
  });

  /** The current state against the newest proposal. */
  protected readonly comparePair = computed(() => {
    const current = this.store.current();
    const latest = this.store.proposals().at(-1);
    return current && latest ? { a: current.id, b: latest.id } : null;
  });

  constructor() {
    effect(() => {
      const id = this.room().id;
      untracked(() => void this.store.load(id));
    });
  }

  protected thumbnail(design: DesignSummary): string | null {
    return this.broken().has(design.id) ? null : this.api.mediaUrl(design.thumbnailUrl);
  }

  protected thumbnailFailed(id: string): void {
    this.broken.update((set) => new Set(set).add(id));
  }

  protected error(control: FormControl<string>): string | null {
    return controlError(control, this.submitted());
  }

  protected openNew(from: DesignSummary | null = null): void {
    this.renaming.set(null);
    this.open(this.store.suggestedName(), from?.id ?? this.store.current()?.id ?? '');
  }

  protected openRename(design: DesignSummary): void {
    this.renaming.set(design);
    this.open(design.name, '');
  }

  private open(name: string, from: string): void {
    this.store.dismissError();
    this.submitted.set(false);
    this.form.reset({ name, from });
    this.dialogOpen.set(true);
    this.nameDialog().nativeElement.showModal();
  }

  protected onDialogClosed(): void {
    this.dialogOpen.set(false);
    this.store.dismissError();
  }

  protected async submit(): Promise<void> {
    this.submitted.set(true);
    if (this.form.invalid) return;
    const name = this.form.controls.name.value.trim();
    const renaming = this.renaming();
    if (renaming) {
      if (await this.store.rename(renaming, name)) {
        this.nameDialog().nativeElement.close();
        this.notice.set(`Renamed to “${name}”.`);
      }
      return;
    }
    const created = await this.store.create(name, this.form.controls.from.value || null);
    if (created) {
      this.nameDialog().nativeElement.close();
      await this.router.navigate(['/app/designs', created.id]);
    }
  }

  protected async remove(design: DesignSummary): Promise<void> {
    this.deleting.set(design);
    if ((await this.confirmDelete().ask()) && (await this.store.remove(design))) {
      this.notice.set(`“${design.name}” has been deleted.`);
    }
  }
}
