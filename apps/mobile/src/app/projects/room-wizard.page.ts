import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { IonBackButton, IonButtons, IonContent, IonHeader, IonTitle, IonToolbar } from '@ionic/angular';
import { WIZARD_ROOM_NAMES } from '@spacecraft/planner/engine';
import { RoomWizard, type WizardResult } from '@spacecraft/planner/feature';
import { ProjectsApi } from '@spacecraft/projects/state';
import { ApiError } from '@spacecraft/shared/data-access';

/**
 * The room wizard (PLAN 19.1, 19.2) inside an Ionic page: `new/wizard` makes a single-room project and
 * `projects/:id/wizard` adds a room to a house, each saved with its furnished first design in one request.
 */
@Component({
  selector: 'sc-room-wizard-page',
  imports: [IonHeader, IonToolbar, IonButtons, IonBackButton, IonTitle, IonContent, RoomWizard],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ion-header class="ion-no-border">
      <ion-toolbar>
        <ion-buttons slot="start">
          <ion-back-button [defaultHref]="id() ? '/projects/' + id() : '/'" />
        </ion-buttons>
        <ion-title>Room wizard</ion-title>
      </ion-toolbar>
    </ion-header>
    <ion-content class="ion-padding">
      <sc-room-wizard
        [purpose]="id() ? 'room' : 'project'"
        [busy]="saving()"
        [error]="error()"
        (finished)="save($event)"
      />
    </ion-content>
  `,
})
export class RoomWizardPage {
  private readonly api = inject(ProjectsApi);
  private readonly router = inject(Router);

  /** The house to add the room to; absent for a new project. */
  readonly id = input<string | undefined>();

  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);

  protected async save(result: WizardResult): Promise<void> {
    this.saving.set(true);
    this.error.set(null);
    try {
      const houseId = this.id();
      let designId: string | null;
      if (houseId) {
        const room = await this.api.createRoom(houseId, {
          name: result.name,
          floorLevel: 0,
          templateId: null,
          geometry: result.geometry,
          scene: result.scene,
        });
        designId = room.currentDesignId ?? null;
      } else {
        const project = await this.api.createProject({
          name: result.name,
          type: 'room',
          description: null,
          templateId: null,
          room: { name: WIZARD_ROOM_NAMES[result.roomType], geometry: result.geometry, scene: result.scene },
        });
        const [room] = await this.api.listRooms(project.id);
        designId = room?.currentDesignId ?? null;
      }
      // Replace the wizard in the back stack, so Back from the planner doesn't reopen it.
      await this.router.navigate(designId ? ['/designs', designId] : ['/'], { replaceUrl: true });
    } catch (e) {
      const error = ApiError.from(e);
      this.error.set(Object.values(error.fieldErrors)[0]?.[0] ?? error.userMessage);
    } finally {
      this.saving.set(false);
    }
  }
}
