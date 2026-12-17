import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { WIZARD_ROOM_NAMES } from '@spacecraft/planner/engine';
import { RoomWizard, type WizardResult } from '@spacecraft/planner/feature';
import { ProjectsApi } from '@spacecraft/projects/state';
import { ApiError } from '@spacecraft/shared/data-access';
import { Button } from '@spacecraft/shared/ui';

/**
 * The room wizard as a page (PLAN 19.1, 19.2): `/app/new/wizard` makes a single-room project, and
 * `/app/projects/{id}/wizard` adds a room to a house. Either way the room and its first design are saved in one
 * request, then the planner opens.
 */
@Component({
  selector: 'sc-room-wizard-page',
  imports: [RouterLink, Button, RoomWizard],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './workspace-page.scss',
  template: `
    <div class="sc-container page">
      <header class="page__header">
        <div class="page__title">
          <p class="sc-eyebrow">Room wizard</p>
          <h1>{{ id() ? 'Add a room with the wizard' : 'Make a room with the wizard' }}</h1>
          <p class="sc-muted">Five quick steps. Everything stays editable afterwards in the planner.</p>
        </div>
        <div class="actions">
          <a scButton="ghost" [routerLink]="id() ? ['/app/projects', id()] : ['/app/projects']">Cancel</a>
        </div>
      </header>
      <sc-room-wizard
        [purpose]="id() ? 'room' : 'project'"
        [busy]="saving()"
        [error]="error()"
        (finished)="save($event)"
      />
    </div>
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
      const designId = houseId ? await this.addRoom(houseId, result) : await this.createProject(result);
      await this.router.navigate(designId ? ['/app/designs', designId] : ['/app/projects']);
    } catch (e) {
      const error = ApiError.from(e);
      this.error.set(Object.values(error.fieldErrors)[0]?.[0] ?? error.userMessage);
    } finally {
      this.saving.set(false);
    }
  }

  private async createProject(result: WizardResult): Promise<string | null> {
    const project = await this.api.createProject({
      name: result.name,
      type: 'room',
      description: null,
      templateId: null,
      room: { name: WIZARD_ROOM_NAMES[result.roomType], geometry: result.geometry, scene: result.scene },
    });
    const [room] = await this.api.listRooms(project.id);
    return room?.currentDesignId ?? null;
  }

  private async addRoom(houseId: string, result: WizardResult): Promise<string | null> {
    const room = await this.api.createRoom(houseId, {
      name: result.name,
      floorLevel: 0,
      templateId: null,
      geometry: result.geometry,
      scene: result.scene,
    });
    return room.currentDesignId ?? null;
  }
}
