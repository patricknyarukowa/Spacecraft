import { DatePipe } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ChangeDetectionStrategy, Component, OnInit, inject, input, signal, viewChild } from '@angular/core';
import {
  type AbstractControl,
  FormArray,
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  Validators,
  type ValidationErrors,
} from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { LucidePlus, LucideTrash2 } from '@lucide/angular';
import {
  AdminApi,
  CATALOGUE_CATEGORIES,
  CATALOGUE_LICENCES,
  requiresAttribution,
} from '@spacecraft/admin/state';
import { ApiError } from '@spacecraft/shared/data-access';
import type {
  CatalogueCategory,
  CatalogueItemRequest,
  CatalogueItemResponse,
} from '@spacecraft/shared/models';
import {
  Alert,
  Button,
  ConfirmDialog,
  FormField,
  Input,
  StatusBadge,
  controlError,
  DEFAULT_ERROR_MESSAGES,
} from '@spacecraft/shared/ui';
import { readNotice } from '../workspace/projects';
import { CATEGORY_LABEL, formatBytes } from './catalogue-list';

/** Mirrors server CatalogueRules; the server validates again. */
const RULES = {
  minMm: 10,
  maxMm: 10_000,
  minScale: 0.25,
  maxScale: 4,
  maxVariants: 12,
  maxElevationMm: 5000,
} as const;
const MODEL_MAX_BYTES = 25 * 1024 * 1024;
const IMAGE_MAX_BYTES = 15 * 1024 * 1024;
const IMAGE_ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,.jpg,.jpeg,.png,.webp,.heic';

const MESSAGES: Readonly<Record<string, (error: unknown) => string>> = {
  ...DEFAULT_ERROR_MESSAGES,
  min: (e) => `Use at least ${(e as { min: number }).min}.`,
  max: (e) => `Use at most ${(e as { max: number }).max}.`,
  pattern: () => 'Check the format.',
  integer: () => 'Use whole millimetres.',
  hex: () => 'Use a colour like #A1B2C3.',
  https: () => 'Use an https:// link.',
  attribution: () => 'CC-BY licences need an attribution.',
  scaleOrder: () => 'The smallest size must be 100% or less, and the largest 100% or more.',
};

const integer = (control: AbstractControl): ValidationErrors | null =>
  control.value === null || Number.isInteger(control.value) ? null : { integer: true };

function newVariant(name = '', colourHex = '#C8BFB0') {
  return new FormGroup({
    name: new FormControl(name, {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(40)],
    }),
    colourHex: new FormControl(colourHex, {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(/^#[0-9A-Fa-f]{6}$/)],
    }),
  });
}

function size() {
  return new FormControl<number | null>(null, [
    Validators.required,
    Validators.min(RULES.minMm),
    Validators.max(RULES.maxMm),
    integer,
  ]);
}

/** Create or edit one catalogue item: metadata, variants, the GLB model and the thumbnail, retire/restore. */
@Component({
  selector: 'sc-admin-catalogue-edit',
  imports: [
    DatePipe,
    ReactiveFormsModule,
    RouterLink,
    Alert,
    Button,
    ConfirmDialog,
    FormField,
    Input,
    StatusBadge,
    LucidePlus,
    LucideTrash2,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './admin-page.scss',
  template: `
    <div class="page">
      <a class="page__back" routerLink="/admin/catalogue">← Catalogue</a>
      <header class="page__header">
        <div>
          <h1>{{ item()?.name ?? (id() ? 'Catalogue item' : 'New catalogue item') }}</h1>
          @if (item(); as current) {
            <p class="sc-muted">
              <sc-status-badge [tone]="current.isActive ? 'success' : 'neutral'">
                {{ current.isActive ? 'Active' : 'Retired' }}
              </sc-status-badge>
              Updated {{ current.updatedAt | date: 'd MMM y, HH:mm' }}
            </p>
          }
        </div>
      </header>

      @if (problem()) {
        <sc-alert tone="danger">
          {{ problem() }}
          @if (stale()) {
            <button scButton="secondary" size="sm" type="button" (click)="reload()">
              Load the latest version
            </button>
          }
        </sc-alert>
      } @else if (notice()) {
        <sc-alert tone="success">{{ notice() }}</sc-alert>
      }

      @if (loading()) {
        <p class="sc-muted" role="status">Loading…</p>
      } @else {
        <div class="split">
          <form class="panel sc-form" [formGroup]="form" (ngSubmit)="save()" novalidate>
            <h2>Details</h2>
            <sc-form-field label="Name" [error]="error('name')">
              <input scInput type="text" formControlName="name" maxlength="100" autocomplete="off" />
            </sc-form-field>
            <sc-form-field label="Category" [error]="error('category')">
              <select scInput formControlName="category">
                @for (category of categories; track category) {
                  <option [value]="category">{{ categoryLabel[category] }}</option>
                }
              </select>
            </sc-form-field>

            <fieldset>
              <legend>Real-world size (millimetres)</legend>
              <div class="grid-3">
                <sc-form-field label="Width" [error]="error('widthMm')">
                  <input
                    scInput
                    type="number"
                    inputmode="numeric"
                    formControlName="widthMm"
                    min="10"
                    max="10000"
                    step="1"
                  />
                </sc-form-field>
                <sc-form-field label="Depth" [error]="error('depthMm')">
                  <input
                    scInput
                    type="number"
                    inputmode="numeric"
                    formControlName="depthMm"
                    min="10"
                    max="10000"
                    step="1"
                  />
                </sc-form-field>
                <sc-form-field label="Height" [error]="error('heightMm')">
                  <input
                    scInput
                    type="number"
                    inputmode="numeric"
                    formControlName="heightMm"
                    min="10"
                    max="10000"
                    step="1"
                  />
                </sc-form-field>
              </div>
              <sc-form-field
                label="Mounting height"
                hint="Millimetres above the floor where the item is placed: 0 for floor-standing, about 1450 for a kitchen wall cabinet."
                [error]="error('elevationMm')"
              >
                <input
                  scInput
                  type="number"
                  inputmode="numeric"
                  formControlName="elevationMm"
                  min="0"
                  max="5000"
                  step="1"
                />
              </sc-form-field>
            </fieldset>

            <fieldset>
              <legend>How far people may resize it</legend>
              <div class="grid-2">
                <sc-form-field label="Smallest (× real size)" [error]="error('minScale')">
                  <input
                    scInput
                    type="number"
                    inputmode="decimal"
                    formControlName="minScale"
                    min="0.25"
                    max="1"
                    step="0.05"
                  />
                </sc-form-field>
                <sc-form-field label="Largest (× real size)" [error]="error('maxScale')">
                  <input
                    scInput
                    type="number"
                    inputmode="decimal"
                    formControlName="maxScale"
                    min="1"
                    max="4"
                    step="0.05"
                  />
                </sc-form-field>
              </div>
            </fieldset>

            <fieldset>
              <legend>Licence</legend>
              <div class="grid-2">
                <sc-form-field label="Licence" [error]="error('licence')">
                  <select scInput formControlName="licence">
                    @for (licence of licences; track licence) {
                      <option [value]="licence">{{ licence }}</option>
                    }
                  </select>
                </sc-form-field>
                <sc-form-field
                  label="Attribution"
                  [optional]="!needsAttribution()"
                  hint="Shown in the app and ASSETS.md."
                  [error]="error('attribution')"
                >
                  <input
                    scInput
                    type="text"
                    formControlName="attribution"
                    maxlength="300"
                    autocomplete="off"
                  />
                </sc-form-field>
              </div>
              <sc-form-field
                label="Source page"
                [optional]="true"
                hint="Where the model came from (https only)."
                [error]="error('sourceUrl')"
              >
                <input
                  scInput
                  type="url"
                  formControlName="sourceUrl"
                  maxlength="500"
                  autocomplete="off"
                  placeholder="https://"
                />
              </sc-form-field>
            </fieldset>

            <fieldset formArrayName="variants">
              <legend>Colour variants ({{ variants.length }} of {{ maxVariants }})</legend>
              <div class="sc-form">
                @for (variant of variants.controls; track variant; let i = $index) {
                  <div class="repeat-row" [formGroupName]="i">
                    <div class="repeat-row__head">
                      <h3>
                        <span
                          class="swatch"
                          [style.background-color]="swatch(variant.value.colourHex)"
                          aria-hidden="true"
                        ></span>
                        Variant {{ i + 1 }}
                      </h3>
                      <button
                        scButton="ghost"
                        size="sm"
                        type="button"
                        (click)="variants.removeAt(i)"
                        [attr.aria-label]="'Remove variant ' + (i + 1)"
                      >
                        <svg lucideTrash2 aria-hidden="true"></svg>
                      </button>
                    </div>
                    <div class="grid-2">
                      <sc-form-field label="Name" [error]="error('variants.' + i + '.name')">
                        <input scInput type="text" formControlName="name" maxlength="40" autocomplete="off" />
                      </sc-form-field>
                      <sc-form-field label="Colour (hex)" [error]="error('variants.' + i + '.colourHex')">
                        <input
                          scInput
                          type="text"
                          formControlName="colourHex"
                          maxlength="7"
                          autocomplete="off"
                          spellcheck="false"
                        />
                      </sc-form-field>
                    </div>
                  </div>
                }
                @if (variants.length < maxVariants) {
                  <div>
                    <button
                      scButton="secondary"
                      size="sm"
                      type="button"
                      (click)="variants.push(newVariant())"
                    >
                      <svg lucidePlus aria-hidden="true"></svg> Add variant
                    </button>
                  </div>
                }
              </div>
            </fieldset>

            <div class="actions">
              <button scButton type="submit" [disabled]="busy() !== null">
                {{ busy() === 'save' ? 'Saving…' : item() ? 'Save changes' : 'Create item' }}
              </button>
              <a scButton="ghost" routerLink="/admin/catalogue">Cancel</a>
            </div>
          </form>

          <div class="page">
            @if (item(); as current) {
              <section class="panel" aria-labelledby="model-title">
                <h2 id="model-title">3D model</h2>
                <p class="sc-muted">
                  A self-contained glTF binary (.glb) up to 25 MB. External files and links inside the model
                  are refused.
                </p>
                @if (current.modelBytes && current.modelUrl) {
                  <p>Current model: {{ bytes(current.modelBytes) }}</p>
                } @else {
                  <sc-status-badge tone="warning">No model yet</sc-status-badge>
                }
                <sc-form-field label="Upload a model" [error]="modelError()">
                  <input
                    scInput
                    type="file"
                    accept=".glb,model/gltf-binary"
                    [disabled]="busy() !== null"
                    (change)="upload('model', $event)"
                  />
                </sc-form-field>
                @if (busy() === 'model') {
                  <p class="sc-muted" role="status">Checking and uploading the model…</p>
                }
              </section>

              <section class="panel" aria-labelledby="thumb-title">
                <h2 id="thumb-title">Thumbnail</h2>
                <p class="sc-muted">
                  JPEG, PNG, WebP or HEIC up to 15 MB. It is re-encoded and its metadata removed.
                </p>
                @if (api.mediaUrl(current.thumbnailUrl); as src) {
                  <img
                    class="thumb thumb--large"
                    [src]="src"
                    [alt]="'Thumbnail of ' + current.name"
                    width="160"
                    height="160"
                  />
                }
                <sc-form-field label="Upload a thumbnail" [error]="thumbnailError()">
                  <input
                    scInput
                    type="file"
                    [accept]="imageAccept"
                    [disabled]="busy() !== null"
                    (change)="upload('thumbnail', $event)"
                  />
                </sc-form-field>
                @if (busy() === 'thumbnail') {
                  <p class="sc-muted" role="status">Processing the image…</p>
                }
              </section>

              <section class="panel" [class.panel--danger]="current.isActive" aria-labelledby="status-title">
                <h2 id="status-title">{{ current.isActive ? 'Retire' : 'Restore' }}</h2>
                @if (current.isActive) {
                  <p class="sc-muted">
                    Retired items disappear from the catalogue but stay in designs that already use them.
                  </p>
                  <div class="actions">
                    <button scButton="danger" type="button" [disabled]="busy() !== null" (click)="retire()">
                      Retire item…
                    </button>
                  </div>
                } @else {
                  <p class="sc-muted">Restoring puts the item back in the catalogue for everyone.</p>
                  <div class="actions">
                    <button
                      scButton="secondary"
                      type="button"
                      [disabled]="busy() !== null"
                      (click)="restore()"
                    >
                      Restore item
                    </button>
                  </div>
                }
              </section>
            } @else {
              <section class="panel">
                <h2>Model and thumbnail</h2>
                <p class="sc-muted">Create the item first, then upload its model and thumbnail here.</p>
              </section>
            }
          </div>
        </div>
      }
    </div>

    <sc-confirm-dialog #confirmRetire heading="Retire this item?" confirmLabel="Retire" tone="danger">
      <p>People will no longer find it in the catalogue. Designs that already use it keep it.</p>
    </sc-confirm-dialog>
  `,
  styles: `
    .thumb--large {
      width: 10rem;
      height: 10rem;
    }
  `,
})
export class AdminCatalogueEdit implements OnInit {
  /** Route parameter (absent on /catalogue/new). */
  readonly id = input<string>();

  protected readonly api = inject(AdminApi);
  private readonly router = inject(Router);
  private readonly confirmRetire = viewChild.required<ConfirmDialog>('confirmRetire');

  protected readonly categories = CATALOGUE_CATEGORIES;
  protected readonly categoryLabel = CATEGORY_LABEL;
  protected readonly licences = CATALOGUE_LICENCES;
  protected readonly maxVariants = RULES.maxVariants;
  protected readonly imageAccept = IMAGE_ACCEPT;
  protected readonly bytes = formatBytes;
  protected readonly newVariant = () => newVariant();
  /** Only a validated hex value reaches the style binding. */
  protected readonly swatch = (hex: string | undefined) =>
    hex && /^#[0-9A-Fa-f]{6}$/.test(hex) ? hex : null;

  protected readonly item = signal<CatalogueItemResponse | null>(null);
  protected readonly loading = signal(false);
  protected readonly busy = signal<'save' | 'model' | 'thumbnail' | 'status' | null>(null);
  protected readonly submitted = signal(false);
  protected readonly notice = signal<string | null>(readNotice(this.router));
  protected readonly problem = signal<string | null>(null);
  protected readonly stale = signal(false);
  protected readonly modelError = signal<string | null>(null);
  protected readonly thumbnailError = signal<string | null>(null);
  protected readonly needsAttribution = signal(false);

  protected readonly form = new FormGroup({
    name: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(100)],
    }),
    category: new FormControl<CatalogueCategory>('living', {
      nonNullable: true,
      validators: [Validators.required],
    }),
    widthMm: size(),
    depthMm: size(),
    heightMm: size(),
    elevationMm: new FormControl<number | null>(0, [
      Validators.required,
      Validators.min(0),
      Validators.max(RULES.maxElevationMm),
      integer,
    ]),
    minScale: new FormControl<number | null>(0.5, [
      Validators.required,
      Validators.min(RULES.minScale),
      Validators.max(1),
    ]),
    maxScale: new FormControl<number | null>(2, [
      Validators.required,
      Validators.min(1),
      Validators.max(RULES.maxScale),
    ]),
    licence: new FormControl<string>('CC0-1.0', { nonNullable: true, validators: [Validators.required] }),
    attribution: new FormControl('', {
      nonNullable: true,
      validators: [
        Validators.maxLength(300),
        (c) =>
          requiresAttribution(c.parent?.get('licence')?.value ?? '') && !String(c.value).trim()
            ? { attribution: true }
            : null,
      ],
    }),
    sourceUrl: new FormControl('', {
      nonNullable: true,
      validators: [
        Validators.maxLength(500),
        (c) => (!c.value || /^https:\/\/[^\s@/]+(\/\S*)?$/i.test(c.value) ? null : { https: true }),
      ],
    }),
    variants: new FormArray<ReturnType<typeof newVariant>>([]),
  });
  protected readonly variants = this.form.controls.variants;

  constructor() {
    this.form.controls.licence.valueChanges.pipe(takeUntilDestroyed()).subscribe((licence) => {
      this.needsAttribution.set(requiresAttribution(licence));
      this.form.controls.attribution.updateValueAndValidity();
    });
  }

  async ngOnInit(): Promise<void> {
    const id = this.id();
    if (id) {
      await this.load(id);
    }
  }

  protected error(path: string): string | null {
    return controlError(this.form.get(path), this.submitted(), MESSAGES);
  }

  protected async reload(): Promise<void> {
    const id = this.item()?.id;
    if (id) {
      await this.load(id);
      this.notice.set('Loaded the latest version. Make your changes again.');
    }
  }

  protected async save(): Promise<void> {
    this.submitted.set(true);
    if (this.form.invalid || this.busy()) {
      return;
    }
    const value = this.form.getRawValue();
    if ((value.minScale ?? 0) > 1 || (value.maxScale ?? 0) < 1) {
      this.problem.set(MESSAGES['scaleOrder'](null));
      return;
    }
    const request: CatalogueItemRequest = {
      name: value.name.trim(),
      category: value.category,
      widthMm: value.widthMm ?? 0,
      depthMm: value.depthMm ?? 0,
      heightMm: value.heightMm ?? 0,
      elevationMm: value.elevationMm ?? 0,
      minScale: value.minScale ?? 1,
      maxScale: value.maxScale ?? 1,
      variants: value.variants.map((v) => ({ name: v.name.trim(), colourHex: v.colourHex.toUpperCase() })),
      licence: value.licence,
      attribution: value.attribution.trim() || null,
      sourceUrl: value.sourceUrl.trim() || null,
    };

    this.busy.set('save');
    this.problem.set(null);
    this.notice.set(null);
    this.stale.set(false);
    try {
      const current = this.item();
      if (current) {
        this.apply(await this.api.updateCatalogueItem(current.id, request, current.version));
        this.notice.set('Changes saved.');
      } else {
        const created = await this.api.createCatalogueItem(request);
        await this.router.navigate(['/admin/catalogue', created.id], {
          replaceUrl: true,
          state: { notice: 'Item created. Now upload its model and thumbnail.' },
        });
      }
    } catch (e) {
      this.showError(ApiError.from(e));
    } finally {
      this.busy.set(null);
    }
  }

  protected async upload(kind: 'model' | 'thumbnail', event: Event): Promise<void> {
    const inputElement = event.target as HTMLInputElement;
    const file = inputElement.files?.[0];
    const current = this.item();
    const setError = kind === 'model' ? this.modelError : this.thumbnailError;
    setError.set(null);
    if (!file || !current) {
      return;
    }
    // Quick checks for fast feedback only; the server inspects the bytes.
    const max = kind === 'model' ? MODEL_MAX_BYTES : IMAGE_MAX_BYTES;
    if (file.size > max) {
      setError.set(`The file is ${formatBytes(file.size)}; the limit is ${formatBytes(max)}.`);
      inputElement.value = '';
      return;
    }
    if (kind === 'model' && !file.name.toLowerCase().endsWith('.glb')) {
      setError.set('Choose a .glb file.');
      inputElement.value = '';
      return;
    }

    this.busy.set(kind);
    this.notice.set(null);
    this.problem.set(null);
    try {
      const updated =
        kind === 'model'
          ? await this.api.uploadCatalogueModel(current.id, file, file.name)
          : await this.api.uploadCatalogueThumbnail(current.id, file, file.name);
      this.item.set(updated); // keeps the version fresh for the next save
      this.notice.set(kind === 'model' ? 'Model uploaded.' : 'Thumbnail updated.');
    } catch (e) {
      const error = ApiError.from(e);
      setError.set(error.fieldError('file') ?? error.userMessage);
    } finally {
      this.busy.set(null);
      inputElement.value = '';
    }
  }

  protected async retire(): Promise<void> {
    const current = this.item();
    if (current && (await this.confirmRetire().ask())) {
      await this.changeStatus(() => this.api.retireCatalogueItem(current.id), 'Item retired.');
    }
  }

  protected async restore(): Promise<void> {
    const current = this.item();
    if (current) {
      await this.changeStatus(() => this.api.restoreCatalogueItem(current.id), 'Item restored.');
    }
  }

  private async changeStatus(action: () => Promise<CatalogueItemResponse>, success: string): Promise<void> {
    this.busy.set('status');
    this.problem.set(null);
    try {
      this.item.set(await action());
      this.notice.set(success);
    } catch (e) {
      this.problem.set(ApiError.from(e).userMessage);
    } finally {
      this.busy.set(null);
    }
  }

  private async load(id: string): Promise<void> {
    this.loading.set(true);
    this.problem.set(null);
    this.stale.set(false);
    try {
      this.apply(await this.api.getCatalogueItem(id));
    } catch (e) {
      this.problem.set(ApiError.from(e).userMessage);
    } finally {
      this.loading.set(false);
    }
  }

  private apply(item: CatalogueItemResponse): void {
    this.item.set(item);
    this.variants.clear();
    for (const variant of item.variants) {
      this.variants.push(newVariant(variant.name, variant.colourHex));
    }
    this.form.reset({
      name: item.name,
      category: item.category,
      widthMm: item.widthMm,
      depthMm: item.depthMm,
      heightMm: item.heightMm,
      elevationMm: item.elevationMm,
      minScale: item.minScale,
      maxScale: item.maxScale,
      licence: item.licence,
      attribution: item.attribution ?? '',
      sourceUrl: item.sourceUrl ?? '',
    });
    this.submitted.set(false);
  }

  private showError(error: ApiError): void {
    if (error.status === 412) {
      this.stale.set(true);
      this.problem.set(
        'Someone else changed this item while you were editing it. Your changes were not saved.',
      );
      return;
    }
    let unmatched = false;
    for (const [key, messages] of Object.entries(error.fieldErrors)) {
      // Server keys look like "widthMm" or "variants[0].colourHex" (either casing).
      const path = key
        .replace(/\[(\d+)\]/g, '.$1')
        .split('.')
        .map((part) => part.charAt(0).toLowerCase() + part.slice(1))
        .join('.');
      const control = this.form.get(path);
      if (control && messages[0]) {
        control.setErrors({ server: messages[0] });
        control.markAsTouched();
      } else {
        unmatched = true;
      }
    }
    if (unmatched || Object.keys(error.fieldErrors).length === 0) {
      this.problem.set(error.userMessage);
    }
  }
}
