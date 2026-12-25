import { ChangeDetectionStrategy, Component, computed, inject, input, viewChild } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import {
  type ComparePair,
  type FlushesChanges,
  HouseEditor,
  HouseEditorStore,
} from '@spacecraft/planner/feature';
import { Button } from '@spacecraft/shared/ui';
import { PROJECTS_STEP, PathBar, type PathStep } from './path-bar';

/**
 * `/app/projects/:id/house`: the whole house in one editor (Phase 14, PLAN section 20.1). `?version=` opens a
 * version, `?room=` starts on a room's floor with it selected. The editor is shared with the Android app.
 */
@Component({
  selector: 'sc-house-page',
  imports: [PathBar, RouterLink, Button, HouseEditor],
  providers: [HouseEditorStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./projects-page.scss', './design-plan.scss'],
  template: `
    <sc-path-bar [steps]="path()" />
    <div class="design-page">
      @if (store.notFound()) {
        <section class="empty" aria-labelledby="missing-title">
          <h1 id="missing-title">House not found</h1>
          <p class="sc-muted">It may have been deleted, or the link is wrong.</p>
          <a scButton="secondary" routerLink="/app/projects">Back to your projects</a>
        </section>
      } @else {
        <h1 class="sc-visually-hidden">{{ store.projectName() ?? 'House' }}: house editor</h1>
        <sc-house-editor
          [projectId]="id()"
          [versionId]="version() ?? null"
          [roomId]="room() ?? null"
          (compare)="openCompare($event)"
        />
      }
    </div>
  `,
})
export class HousePage implements FlushesChanges {
  readonly id = input.required<string>();
  /** Query parameters. */
  readonly version = input<string | undefined>();
  readonly room = input<string | undefined>();
  protected readonly store = inject(HouseEditorStore);
  protected readonly path = computed<PathStep[]>(() => [
    PROJECTS_STEP,
    { kind: 'project', label: this.store.projectName() ?? 'Project', link: ['/app/projects', this.id()] },
    { kind: 'version', label: this.store.versionName() ?? 'House' },
  ]);
  private readonly router = inject(Router);
  private readonly editor = viewChild(HouseEditor);

  flush(): Promise<boolean> {
    return this.editor()?.flush() ?? Promise.resolve(true);
  }

  protected openCompare(pair: ComparePair): void {
    void this.router.navigate(['/app/projects', this.id(), 'house', 'compare'], { queryParams: { ...pair } });
  }
}
