import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import {
  ActionSheetController,
  AlertController,
  IonButton,
  IonIcon,
  IonItem,
  IonLabel,
  IonList,
  IonListHeader,
  IonThumbnail,
} from '@ionic/angular';
import {
  DESIGN_NAME_MAX_LENGTH,
  MAX_DESIGNS_PER_ROOM,
  ProjectsApi,
  RoomDesignsStore,
} from '@spacecraft/projects/state';
import type { DesignSummary, RoomResponse } from '@spacecraft/shared/models';
import { Alert } from '@spacecraft/shared/ui';
import { addIcons } from 'ionicons';
import { add, ellipsisVertical, gitCompareOutline } from 'ionicons/icons';

/**
 * The room page's designs on Android (Phase 7): the current state and proposals with their latest render. Each
 * design's actions are in an action sheet so every one is a labelled button; names are asked in an alert.
 */
@Component({
  selector: 'sc-room-designs',
  imports: [RouterLink, IonButton, IonIcon, IonItem, IonLabel, IonList, IonListHeader, IonThumbnail, Alert],
  providers: [RoomDesignsStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './projects.page.scss',
  template: `
    <ion-list class="designs" aria-labelledby="designs-title">
      <ion-list-header>
        <h2 id="designs-title">Designs</h2>
      </ion-list-header>
      @if (store.error(); as error) {
        <sc-alert tone="danger">{{ error }}</sc-alert>
      }
      @for (d of store.designs(); track d.id) {
        <ion-item>
          <ion-thumbnail slot="start" class="room-thumb" aria-hidden="true">
            @if (thumbnail(d); as src) {
              <img [src]="src" alt="" loading="lazy" decoding="async" (error)="thumbnailFailed(d.id)" />
            }
          </ion-thumbnail>
          <ion-label>
            <h3>
              <a class="room-link" [routerLink]="['/designs', d.id]">{{ d.name }}</a>
            </h3>
            <p>
              {{ d.isCurrentState ? 'As it is · ' : '' }}{{ d.itemCount }}
              {{ d.itemCount === 1 ? 'item' : 'items' }}
            </p>
          </ion-label>
          <ion-button
            slot="end"
            fill="clear"
            [attr.aria-label]="'Actions for ' + d.name"
            [disabled]="store.busy()"
            (click)="actions(d)"
          >
            <ion-icon slot="icon-only" name="ellipsis-vertical" aria-hidden="true" />
          </ion-button>
        </ion-item>
      }
    </ion-list>
    <div class="design-buttons">
      <ion-button fill="outline" [disabled]="store.atLimit() || store.busy()" (click)="newDesign()">
        <ion-icon slot="start" name="add" aria-hidden="true" /> New design
      </ion-button>
      @if (comparePair(); as pair) {
        <ion-button fill="outline" (click)="compare(pair.a, pair.b)">
          <ion-icon slot="start" name="git-compare-outline" aria-hidden="true" /> Compare
        </ion-button>
      }
    </div>
    @if (store.atLimit()) {
      <p class="muted">This room has {{ maxDesigns }} designs, the most it can have.</p>
    }
  `,
})
export class RoomDesignsSection {
  readonly room = input.required<RoomResponse>();

  protected readonly store = inject(RoomDesignsStore);
  private readonly api = inject(ProjectsApi);
  private readonly router = inject(Router);
  private readonly actionSheets = inject(ActionSheetController);
  private readonly alerts = inject(AlertController);
  private readonly broken = signal<ReadonlySet<string>>(new Set());
  protected readonly maxDesigns = MAX_DESIGNS_PER_ROOM;

  protected readonly comparePair = computed(() => {
    const current = this.store.current();
    const latest = this.store.proposals().at(-1);
    return current && latest ? { a: current.id, b: latest.id } : null;
  });

  constructor() {
    addIcons({ add, ellipsisVertical, gitCompareOutline });
    effect(() => {
      const id = this.room().id;
      untracked(() => void this.store.load(id));
    });
  }

  /** Fresh names and counts after coming back from the planner. */
  reload(): void {
    void this.store.load(this.room().id);
  }

  protected thumbnail(design: DesignSummary): string | null {
    return this.broken().has(design.id) ? null : this.api.mediaUrl(design.thumbnailUrl);
  }

  protected thumbnailFailed(id: string): void {
    this.broken.update((set) => new Set(set).add(id));
  }

  protected async openDesign(design: DesignSummary): Promise<void> {
    await this.router.navigate(['/designs', design.id]);
  }

  protected async compare(a: string, b: string): Promise<void> {
    await this.router.navigate(['/compare'], { queryParams: { a, b } });
  }

  protected async actions(design: DesignSummary): Promise<void> {
    const current = this.store.current();
    const buttons = [
      { text: 'Open', data: 'open' },
      { text: 'Rename', data: 'rename' },
      ...(this.store.atLimit() ? [] : [{ text: 'Make a copy', data: 'copy' }]),
      ...(!design.isCurrentState && current
        ? [{ text: `Compare with ${current.name}`, data: 'compare' }]
        : []),
      ...(!design.isCurrentState ? [{ text: 'Delete', role: 'destructive', data: 'delete' }] : []),
      { text: 'Cancel', role: 'cancel' },
    ];
    const sheet = await this.actionSheets.create({ header: design.name, buttons });
    await sheet.present();
    const { data } = await sheet.onDidDismiss<string>();
    switch (data) {
      case 'open':
        await this.openDesign(design);
        break;
      case 'rename': {
        const name = await this.askName('Rename design', design.name, 'Save');
        if (name) await this.store.rename(design, name);
        break;
      }
      case 'copy':
        await this.create(design.id);
        break;
      case 'compare':
        if (current) await this.compare(current.id, design.id);
        break;
      case 'delete':
        if (await this.confirmDelete(design)) await this.store.remove(design);
        break;
    }
  }

  /** New design: pick what to start from, then name it. */
  protected async newDesign(): Promise<void> {
    const sheet = await this.actionSheets.create({
      header: 'Start the new design from',
      buttons: [
        ...this.store.designs().map((d) => ({ text: `A copy of ${d.name}`, data: d.id })),
        { text: 'The empty room', data: '' },
        { text: 'Cancel', role: 'cancel' },
      ],
    });
    await sheet.present();
    const { data, role } = await sheet.onDidDismiss<string>();
    if (role === 'cancel' || role === 'backdrop' || data === undefined) return;
    await this.create(data || null);
  }

  private async create(fromId: string | null): Promise<void> {
    const name = await this.askName('New design', this.store.suggestedName(), 'Create');
    if (!name) return;
    const created = await this.store.create(name, fromId);
    if (created) await this.router.navigate(['/designs', created.id]);
  }

  private async askName(header: string, value: string, confirm: string): Promise<string | null> {
    const alert = await this.alerts.create({
      header,
      inputs: [
        {
          name: 'name',
          type: 'text',
          value,
          placeholder: 'Name',
          attributes: { maxlength: DESIGN_NAME_MAX_LENGTH, 'aria-label': 'Name', autocomplete: 'off' },
        },
      ],
      buttons: [
        { text: 'Cancel', role: 'cancel' },
        { text: confirm, role: 'confirm' },
      ],
    });
    await alert.present();
    const { role, data } = await alert.onDidDismiss<{ values: { name?: string } }>();
    const name = data?.values.name?.trim() ?? '';
    return role === 'confirm' && name ? name : null;
  }

  private async confirmDelete(design: DesignSummary): Promise<boolean> {
    const alert = await this.alerts.create({
      header: 'Delete this design?',
      message: `“${design.name}” and its preview are deleted permanently. This cannot be undone.`,
      buttons: [
        { text: 'Cancel', role: 'cancel' },
        { text: 'Delete design', role: 'destructive' },
      ],
    });
    await alert.present();
    const { role } = await alert.onDidDismiss();
    return role === 'destructive';
  }
}
