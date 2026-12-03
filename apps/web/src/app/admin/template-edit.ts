import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormArray, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { LucideCopy, LucidePlus, LucideTrash2 } from '@lucide/angular';
import { AdminApi } from '@spacecraft/admin/state';
import {
  GEOMETRY_LIMITS,
  buildGeometry,
  parametricShape,
  openingProblem,
  shapeProblem,
  wallLengthMm,
  type TemplateShape,
} from '@spacecraft/planner/engine';
import { ApiError } from '@spacecraft/shared/data-access';
import type { GeometryOpening, RoomGeometry, RoomTemplateResponse } from '@spacecraft/shared/models';
import {
  Alert,
  Button,
  ConfirmDialog,
  FormField,
  Input,
  StatusBadge,
  controlError,
} from '@spacecraft/shared/ui';
import { readNotice } from '../workspace/projects';
import { PlanPreview } from '../shared/plan-preview';

const IMAGE_MAX_BYTES = 15 * 1024 * 1024;

type OpeningForm = ReturnType<typeof openingGroup>;

function mm(value: number, min = 0) {
  return new FormControl<number>(value, {
    nonNullable: true,
    validators: [Validators.required, Validators.min(min)],
  });
}

function openingGroup(opening: GeometryOpening) {
  return new FormGroup({
    id: new FormControl(opening.id, { nonNullable: true }),
    type: new FormControl<'door' | 'window'>(opening.type === 'door' ? 'door' : 'window', {
      nonNullable: true,
    }),
    wallId: new FormControl(opening.wallId, { nonNullable: true }),
    offsetMm: mm(opening.offsetMm),
    widthMm: mm(opening.widthMm, GEOMETRY_LIMITS.minOpeningSizeMm),
    heightMm: mm(opening.heightMm, GEOMETRY_LIMITS.minOpeningSizeMm),
    sillMm: mm(opening.sillMm),
    hinge: new FormControl<'left' | 'right'>(opening.door?.hinge === 'right' ? 'right' : 'left', {
      nonNullable: true,
    }),
    swing: new FormControl<'in' | 'out'>(opening.door?.swing === 'out' ? 'out' : 'in', { nonNullable: true }),
  });
}

function toOpening(value: OpeningForm['value']): GeometryOpening {
  const door = value.type === 'door';
  return {
    id: value.id ?? '',
    wallId: value.wallId ?? '',
    type: value.type ?? 'window',
    offsetMm: Number(value.offsetMm ?? 0),
    widthMm: Number(value.widthMm ?? 0),
    heightMm: Number(value.heightMm ?? 0),
    sillMm: door ? 0 : Number(value.sillMm ?? 0),
    door: door ? { hinge: value.hinge ?? 'left', swing: value.swing ?? 'in' } : null,
  };
}

/** Create or edit a room template with parametric shapes, openings, a live plan preview and a thumbnail. */
@Component({
  selector: 'sc-admin-template-edit',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    Alert,
    Button,
    ConfirmDialog,
    FormField,
    Input,
    StatusBadge,
    PlanPreview,
    LucidePlus,
    LucideTrash2,
    LucideCopy,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './admin-page.scss',
  template: `
    <div class="page">
      <a class="page__back" routerLink="/admin/templates">← Room templates</a>
      <header class="page__header">
        <div>
          <h1>{{ template()?.name ?? (id() ? 'Room template' : 'New room template') }}</h1>
          @if (template(); as current) {
            <p class="card__meta">
              @if (current.isBuiltIn) {
                <span class="tag">Built-in</span>
              }
              <sc-status-badge [tone]="current.isActive ? 'success' : 'neutral'">
                {{ current.isActive ? 'Active' : 'Retired' }}
              </sc-status-badge>
            </p>
          }
        </div>
        @if (template()) {
          <button scButton="secondary" type="button" [disabled]="busy() !== null" (click)="duplicate()">
            <svg lucideCopy aria-hidden="true"></svg> Duplicate
          </button>
        }
      </header>

      @if (problem()) {
        <sc-alert tone="danger">{{ problem() }}</sc-alert>
      } @else if (notice()) {
        <sc-alert tone="success">{{ notice() }}</sc-alert>
      }
      @if (readOnly()) {
        <sc-alert tone="info"
          >Built-in templates cannot be changed. Duplicate this one to make your own version.</sc-alert
        >
      }

      @if (loading()) {
        <p class="sc-muted" role="status">Loading…</p>
      } @else {
        <div class="split">
          <form class="panel sc-form" [formGroup]="form" (ngSubmit)="save()" novalidate>
            <fieldset class="sc-form" [disabled]="readOnly()">
              <h2>Details</h2>
              <sc-form-field label="Name" [error]="error('name')">
                <input scInput type="text" formControlName="name" maxlength="100" autocomplete="off" />
              </sc-form-field>
              <sc-form-field label="Description" [optional]="true" [error]="error('description')">
                <textarea scInput formControlName="description" rows="2" maxlength="500"></textarea>
              </sc-form-field>

              @if (customGeometry()) {
                <sc-alert tone="info"
                  >This shape was not made with the shape editor, so only its details and openings can change
                  here.</sc-alert
                >
              } @else {
                <fieldset>
                  <legend>Shape</legend>
                  <div class="choice-row">
                    <label class="checkbox"
                      ><input type="radio" formControlName="kind" value="rectangle" /> Rectangle</label
                    >
                    <label class="checkbox"
                      ><input type="radio" formControlName="kind" value="l-shape" /> L-shape</label
                    >
                  </div>
                </fieldset>
                <div class="grid-2">
                  <sc-form-field label="Width (mm)" [error]="error('widthMm')">
                    <input
                      scInput
                      type="number"
                      inputmode="numeric"
                      formControlName="widthMm"
                      min="100"
                      step="10"
                    />
                  </sc-form-field>
                  <sc-form-field label="Depth (mm)" [error]="error('depthMm')">
                    <input
                      scInput
                      type="number"
                      inputmode="numeric"
                      formControlName="depthMm"
                      min="100"
                      step="10"
                    />
                  </sc-form-field>
                  @if (values().kind === 'l-shape') {
                    <sc-form-field
                      label="Cut-out width (mm)"
                      hint="Taken from the far corner."
                      [error]="error('cutWidthMm')"
                    >
                      <input
                        scInput
                        type="number"
                        inputmode="numeric"
                        formControlName="cutWidthMm"
                        min="100"
                        step="10"
                      />
                    </sc-form-field>
                    <sc-form-field label="Cut-out depth (mm)" [error]="error('cutDepthMm')">
                      <input
                        scInput
                        type="number"
                        inputmode="numeric"
                        formControlName="cutDepthMm"
                        min="100"
                        step="10"
                      />
                    </sc-form-field>
                  }
                </div>
              }
              <sc-form-field label="Ceiling height (mm)" [error]="error('ceilingHeightMm')">
                <input
                  scInput
                  type="number"
                  inputmode="numeric"
                  formControlName="ceilingHeightMm"
                  min="1800"
                  max="6000"
                  step="10"
                />
              </sc-form-field>

              <fieldset formArrayName="openings">
                <legend>Doors and windows</legend>
                <div class="sc-form">
                  @for (opening of openings.controls; track opening; let i = $index) {
                    <div class="repeat-row" [formGroupName]="i">
                      <div class="repeat-row__head">
                        <h3>{{ opening.value.type === 'door' ? 'Door' : 'Window' }} {{ i + 1 }}</h3>
                        <button
                          scButton="ghost"
                          size="sm"
                          type="button"
                          (click)="openings.removeAt(i)"
                          [attr.aria-label]="'Remove opening ' + (i + 1)"
                        >
                          <svg lucideTrash2 aria-hidden="true"></svg>
                        </button>
                      </div>
                      <div class="grid-3">
                        <sc-form-field label="Type">
                          <select scInput formControlName="type">
                            <option value="door">Door</option>
                            <option value="window">Window</option>
                          </select>
                        </sc-form-field>
                        <sc-form-field label="Wall">
                          <select scInput formControlName="wallId">
                            @for (wall of walls(); track wall.id) {
                              <option [value]="wall.id">{{ wall.label }}</option>
                            }
                          </select>
                        </sc-form-field>
                        <sc-form-field label="From wall start (mm)">
                          <input
                            scInput
                            type="number"
                            inputmode="numeric"
                            formControlName="offsetMm"
                            min="0"
                            step="10"
                          />
                        </sc-form-field>
                        <sc-form-field label="Width (mm)">
                          <input
                            scInput
                            type="number"
                            inputmode="numeric"
                            formControlName="widthMm"
                            min="100"
                            step="10"
                          />
                        </sc-form-field>
                        <sc-form-field label="Height (mm)">
                          <input
                            scInput
                            type="number"
                            inputmode="numeric"
                            formControlName="heightMm"
                            min="100"
                            step="10"
                          />
                        </sc-form-field>
                        @if (opening.value.type === 'window') {
                          <sc-form-field label="Sill height (mm)">
                            <input
                              scInput
                              type="number"
                              inputmode="numeric"
                              formControlName="sillMm"
                              min="0"
                              step="10"
                            />
                          </sc-form-field>
                        } @else {
                          <sc-form-field label="Hinge">
                            <select scInput formControlName="hinge">
                              <option value="left">Left</option>
                              <option value="right">Right</option>
                            </select>
                          </sc-form-field>
                          <sc-form-field label="Opens">
                            <select scInput formControlName="swing">
                              <option value="in">Inwards</option>
                              <option value="out">Outwards</option>
                            </select>
                          </sc-form-field>
                        }
                      </div>
                      @if (openingProblems()[i]; as message) {
                        <p class="sc-field__error" role="alert">{{ message }}</p>
                      }
                    </div>
                  }
                  <div class="actions">
                    <button scButton="secondary" size="sm" type="button" (click)="addOpening('door')">
                      <svg lucidePlus aria-hidden="true"></svg> Add door
                    </button>
                    <button scButton="secondary" size="sm" type="button" (click)="addOpening('window')">
                      <svg lucidePlus aria-hidden="true"></svg> Add window
                    </button>
                  </div>
                </div>
              </fieldset>
            </fieldset>

            @if (!readOnly()) {
              @if (submitted() && shapeError()) {
                <sc-alert tone="danger">{{ shapeError() }}</sc-alert>
              }
              <div class="actions">
                <button scButton type="submit" [disabled]="busy() !== null">
                  {{ busy() === 'save' ? 'Saving…' : template() ? 'Save changes' : 'Create template' }}
                </button>
                <a scButton="ghost" routerLink="/admin/templates">Cancel</a>
              </div>
            }
          </form>

          <div class="page">
            <section class="panel" aria-labelledby="preview-title">
              <h2 id="preview-title">Plan</h2>
              <sc-plan-preview [geometry]="geometry()" [label]="'Plan of ' + (values().name || 'the room')" />
              <ul class="legend">
                <li class="legend__door">Door</li>
                <li class="legend__window">Window</li>
              </ul>
            </section>

            @if (template(); as current) {
              <section class="panel" aria-labelledby="thumb-title">
                <h2 id="thumb-title">Thumbnail</h2>
                <p class="sc-muted">
                  Optional. JPEG, PNG, WebP or HEIC up to 15 MB; re-encoded with metadata removed.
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
                @if (!current.isBuiltIn) {
                  <sc-form-field label="Upload a thumbnail" [error]="thumbnailError()">
                    <input
                      scInput
                      type="file"
                      accept="image/jpeg,image/png,image/webp,image/heic,.heic"
                      [disabled]="busy() !== null"
                      (change)="uploadThumbnail($event)"
                    />
                  </sc-form-field>
                }
              </section>

              <section class="panel" [class.panel--danger]="current.isActive" aria-labelledby="status-title">
                <h2 id="status-title">{{ current.isActive ? 'Retire' : 'Restore' }}</h2>
                @if (current.isActive) {
                  <p class="sc-muted">
                    Retired templates are hidden when people create rooms. Existing rooms are not affected.
                  </p>
                  <div class="actions">
                    <button scButton="danger" type="button" [disabled]="busy() !== null" (click)="retire()">
                      Retire template…
                    </button>
                  </div>
                } @else {
                  <div class="actions">
                    <button
                      scButton="secondary"
                      type="button"
                      [disabled]="busy() !== null"
                      (click)="restore()"
                    >
                      Restore template
                    </button>
                  </div>
                }
              </section>
            }
          </div>
        </div>
      }
    </div>

    <sc-confirm-dialog #confirmRetire heading="Retire this template?" confirmLabel="Retire" tone="danger">
      <p>
        People will no longer see it when they create a room. Rooms already made from it are not affected.
      </p>
    </sc-confirm-dialog>
  `,
  styles: `
    .thumb--large {
      width: 10rem;
      height: 10rem;
    }
  `,
})
export class AdminTemplateEdit implements OnInit {
  /** Route parameter (absent on /templates/new). */
  readonly id = input<string>();

  protected readonly api = inject(AdminApi);
  private readonly router = inject(Router);
  private readonly confirmRetire = viewChild.required<ConfirmDialog>('confirmRetire');

  protected readonly template = signal<RoomTemplateResponse | null>(null);
  /** Set when the stored geometry is not a shape the parametric editor can produce. */
  protected readonly customGeometry = signal<RoomGeometry | null>(null);
  protected readonly loading = signal(false);
  protected readonly busy = signal<'save' | 'thumbnail' | 'status' | null>(null);
  protected readonly submitted = signal(false);
  protected readonly notice = signal<string | null>(readNotice(this.router));
  protected readonly problem = signal<string | null>(null);
  protected readonly thumbnailError = signal<string | null>(null);

  protected readonly form = new FormGroup({
    name: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(100)],
    }),
    description: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(500)] }),
    kind: new FormControl<TemplateShape['kind']>('rectangle', { nonNullable: true }),
    widthMm: mm(4000, GEOMETRY_LIMITS.minWallLengthMm),
    depthMm: mm(3000, GEOMETRY_LIMITS.minWallLengthMm),
    cutWidthMm: mm(1500, GEOMETRY_LIMITS.minWallLengthMm),
    cutDepthMm: mm(1500, GEOMETRY_LIMITS.minWallLengthMm),
    ceilingHeightMm: new FormControl<number>(GEOMETRY_LIMITS.defaultCeilingMm, {
      nonNullable: true,
      validators: [
        Validators.required,
        Validators.min(GEOMETRY_LIMITS.minCeilingHeightMm),
        Validators.max(GEOMETRY_LIMITS.maxCeilingHeightMm),
      ],
    }),
    openings: new FormArray<OpeningForm>([]),
  });
  protected readonly openings = this.form.controls.openings;
  protected readonly values = toSignal(this.form.valueChanges, { initialValue: this.form.getRawValue() });

  protected readonly readOnly = computed(() => this.template()?.isBuiltIn ?? false);

  protected readonly shape = computed<TemplateShape>(() => {
    const v = this.values();
    const widthMm = Number(v.widthMm);
    const depthMm = Number(v.depthMm);
    return v.kind === 'l-shape'
      ? {
          kind: 'l-shape',
          widthMm,
          depthMm,
          cutWidthMm: Number(v.cutWidthMm),
          cutDepthMm: Number(v.cutDepthMm),
        }
      : { kind: 'rectangle', widthMm, depthMm };
  });

  protected readonly shapeError = computed(() => (this.customGeometry() ? null : shapeProblem(this.shape())));

  protected readonly geometry = computed<RoomGeometry | null>(() => {
    const v = this.values();
    const openings = (v.openings ?? []).map(toOpening);
    const ceiling = Number(v.ceilingHeightMm);
    const custom = this.customGeometry();
    if (custom) {
      return { ...custom, ceilingHeightMm: ceiling, openings };
    }
    return this.shapeError() ? null : buildGeometry(this.shape(), ceiling, openings);
  });

  protected readonly walls = computed(() => {
    const geometry = this.geometry();
    return (geometry?.walls ?? []).map((wall, i) => ({
      id: wall.id,
      label: `Wall ${i + 1} (${((wallLengthMm(geometry as RoomGeometry, wall.id) ?? 0) / 1000).toFixed(2)} m)`,
    }));
  });

  protected readonly openingProblems = computed(() => {
    const geometry = this.geometry();
    return geometry ? geometry.openings.map((o) => openingProblem(geometry, o)) : [];
  });

  async ngOnInit(): Promise<void> {
    const id = this.id();
    if (id) {
      await this.load(id);
    }
  }

  protected error(path: string): string | null {
    return controlError(this.form.get(path), this.submitted());
  }

  protected addOpening(type: 'door' | 'window'): void {
    const used = new Set(this.openings.controls.map((c) => c.value.id));
    let n = 1;
    while (used.has(`o${n}`)) {
      n++;
    }
    const wall = this.walls()[0]?.id ?? 'w1';
    this.openings.push(
      openingGroup(
        type === 'door'
          ? {
              id: `o${n}`,
              wallId: wall,
              type,
              offsetMm: 300,
              widthMm: 820,
              heightMm: 2040,
              sillMm: 0,
              door: { hinge: 'left', swing: 'in' },
            }
          : { id: `o${n}`, wallId: wall, type, offsetMm: 600, widthMm: 1200, heightMm: 1200, sillMm: 900 },
      ),
    );
  }

  protected async save(): Promise<void> {
    this.submitted.set(true);
    const geometry = this.geometry();
    if (
      this.form.invalid ||
      !geometry ||
      this.shapeError() ||
      this.openingProblems().some(Boolean) ||
      this.busy()
    ) {
      return;
    }
    const value = this.form.getRawValue();
    const request = { name: value.name.trim(), description: value.description.trim() || null, geometry };

    this.busy.set('save');
    this.problem.set(null);
    this.notice.set(null);
    try {
      const current = this.template();
      if (current) {
        this.apply(await this.api.updateTemplate(current.id, request));
        this.notice.set('Changes saved.');
      } else {
        const created = await this.api.createTemplate(request);
        await this.router.navigate(['/admin/templates', created.id], {
          replaceUrl: true,
          state: { notice: 'Template created.' },
        });
      }
    } catch (e) {
      const error = ApiError.from(e);
      const nameError = error.fieldError('name');
      if (nameError) {
        this.form.controls.name.setErrors({ server: nameError });
      }
      this.problem.set(error.fieldError('geometry') ?? (nameError ? null : error.userMessage));
    } finally {
      this.busy.set(null);
    }
  }

  protected async duplicate(): Promise<void> {
    const current = this.template();
    if (!current) {
      return;
    }
    this.busy.set('save');
    this.problem.set(null);
    try {
      const copy = await this.api.createTemplate({
        name: `${current.name} (copy)`.slice(0, 100),
        description: current.description,
        geometry: current.geometry,
      });
      await this.router.navigate(['/admin/templates', copy.id], {
        state: { notice: 'Copy created. Adjust it below.' },
      });
    } catch (e) {
      this.problem.set(ApiError.from(e).userMessage);
    } finally {
      this.busy.set(null);
    }
  }

  protected async uploadThumbnail(event: Event): Promise<void> {
    const inputElement = event.target as HTMLInputElement;
    const file = inputElement.files?.[0];
    const current = this.template();
    this.thumbnailError.set(null);
    if (!file || !current) {
      return;
    }
    if (file.size > IMAGE_MAX_BYTES) {
      this.thumbnailError.set('The file is larger than 15 MB.');
      inputElement.value = '';
      return;
    }
    this.busy.set('thumbnail');
    try {
      this.template.set(await this.api.uploadTemplateThumbnail(current.id, file, file.name));
      this.notice.set('Thumbnail updated.');
    } catch (e) {
      const error = ApiError.from(e);
      this.thumbnailError.set(error.fieldError('file') ?? error.userMessage);
    } finally {
      this.busy.set(null);
      inputElement.value = '';
    }
  }

  protected async retire(): Promise<void> {
    const current = this.template();
    if (current && (await this.confirmRetire().ask())) {
      await this.changeStatus(() => this.api.retireTemplate(current.id), 'Template retired.');
    }
  }

  protected async restore(): Promise<void> {
    const current = this.template();
    if (current) {
      await this.changeStatus(() => this.api.restoreTemplate(current.id), 'Template restored.');
    }
  }

  private async changeStatus(action: () => Promise<RoomTemplateResponse>, success: string): Promise<void> {
    this.busy.set('status');
    this.problem.set(null);
    try {
      this.template.set(await action());
      this.notice.set(success);
    } catch (e) {
      this.problem.set(ApiError.from(e).userMessage);
    } finally {
      this.busy.set(null);
    }
  }

  private async load(id: string): Promise<void> {
    this.loading.set(true);
    try {
      this.apply(await this.api.getTemplate(id));
    } catch (e) {
      this.problem.set(ApiError.from(e).userMessage);
    } finally {
      this.loading.set(false);
    }
  }

  private apply(template: RoomTemplateResponse): void {
    this.template.set(template);
    const shape = parametricShape(template.geometry);
    this.customGeometry.set(shape ? null : template.geometry);
    this.openings.clear();
    for (const opening of template.geometry.openings) {
      this.openings.push(openingGroup(opening));
    }
    this.form.patchValue({
      name: template.name,
      description: template.description ?? '',
      ceilingHeightMm: template.geometry.ceilingHeightMm,
      ...(shape ?? {}),
      kind: shape?.kind ?? 'rectangle',
    });
    this.submitted.set(false);
  }
}
