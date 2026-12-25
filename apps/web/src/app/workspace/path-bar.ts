import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, Injectable, inject, input } from '@angular/core';
import { type Params, Router, RouterLink } from '@angular/router';
import {
  LucideArmchair,
  LucideBox,
  LucideCamera,
  LucideColumns2,
  LucideHouse,
  LucideLayers,
  LucideLayoutGrid,
  LucideRuler,
} from '@lucide/angular';

export type PathStepKind =
  'projects' | 'project' | 'room' | 'version' | 'model' | 'photos' | 'from-photos' | 'compare';

/** One place on the path. The last step is the current page; a step without a link is only a name. */
export interface PathStep {
  /** Picks the icon, and identifies the step: a path never holds the same kind twice. */
  readonly kind: PathStepKind;
  readonly label: string;
  readonly link?: readonly string[];
  readonly queryParams?: Params;
}

/** Every path starts here. */
export const PROJECTS_STEP: PathStep = { kind: 'projects', label: 'Projects', link: ['/app/projects'] };

/** The path of the page just left, and the navigation that left it. */
@Injectable({ providedIn: 'root' })
export class PathMemory {
  navigationId: number | undefined;
  kinds: ReadonlySet<PathStepKind> = new Set();
}

/**
 * The path to the current page, directly under the site header. It is drawn like a floor plan: each step is a room,
 * and the doors between them (a plan's door symbol) swing open for the steps that are new.
 */
@Component({
  selector: 'sc-path-bar',
  imports: [
    NgTemplateOutlet,
    RouterLink,
    LucideArmchair,
    LucideBox,
    LucideCamera,
    LucideColumns2,
    LucideHouse,
    LucideLayers,
    LucideLayoutGrid,
    LucideRuler,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './path-bar.scss',
  template: `
    <nav aria-label="Breadcrumb">
      <ol class="path">
        @for (step of steps(); track step.kind; let first = $first; let last = $last) {
          <li
            class="step"
            [class.step--first]="first"
            [class.step--current]="last && !first"
            [class.step--new]="isNew(step)"
            [attr.aria-current]="last && !first ? 'page' : null"
          >
            @if (!first) {
              <svg class="door" viewBox="0 0 26 44" aria-hidden="true">
                <path class="door__wall" d="M1 0v11M1 33v11" />
                <path class="door__swing" pathLength="1" d="M1 11a22 22 0 0 1 22 22" />
                <path class="door__leaf" d="M1 33h22" />
              </svg>
            }
            @if (step.link; as link) {
              <a class="place" [routerLink]="link" [queryParams]="step.queryParams" [title]="step.label">
                <ng-container
                  [ngTemplateOutlet]="icon"
                  [ngTemplateOutletContext]="{ $implicit: step.kind }"
                />
                <span class="place__name">{{ step.label }}</span>
              </a>
            } @else {
              <span class="place" [title]="step.label">
                <ng-container
                  [ngTemplateOutlet]="icon"
                  [ngTemplateOutletContext]="{ $implicit: step.kind }"
                />
                <span class="place__name">{{ step.label }}</span>
              </span>
            }
          </li>
        }
      </ol>
    </nav>

    <ng-template #icon let-kind>
      @switch (kind) {
        @case ('projects') {
          <svg lucideLayoutGrid aria-hidden="true"></svg>
        }
        @case ('project') {
          <svg lucideHouse aria-hidden="true"></svg>
        }
        @case ('room') {
          <svg lucideArmchair aria-hidden="true"></svg>
        }
        @case ('version') {
          <svg lucideLayers aria-hidden="true"></svg>
        }
        @case ('model') {
          <svg lucideRuler aria-hidden="true"></svg>
        }
        @case ('photos') {
          <svg lucideCamera aria-hidden="true"></svg>
        }
        @case ('from-photos') {
          <svg lucideBox aria-hidden="true"></svg>
        }
        @case ('compare') {
          <svg lucideColumns2 aria-hidden="true"></svg>
        }
      }
    </ng-template>
  `,
})
export class PathBar {
  readonly steps = input.required<readonly PathStep[]>();
  private readonly router = inject(Router);
  private readonly memory = inject(PathMemory);
  /** The steps the previous page already showed. Empty when it had no path, such as the dashboard. */
  private readonly before: ReadonlySet<PathStepKind>;

  constructor() {
    const navigationId = this.router.currentNavigation()?.id;
    this.before =
      navigationId !== undefined && navigationId === this.memory.navigationId
        ? this.memory.kinds
        : new Set<PathStepKind>();
    inject(DestroyRef).onDestroy(() => {
      this.memory.navigationId = this.router.currentNavigation()?.id;
      this.memory.kinds = new Set(this.steps().map((step) => step.kind));
    });
  }

  protected isNew(step: PathStep): boolean {
    return !this.before.has(step.kind);
  }
}
