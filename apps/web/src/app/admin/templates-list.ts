import { ChangeDetectionStrategy, Component, OnInit, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LucidePlus } from '@lucide/angular';
import { TemplatesAdminStore } from '@spacecraft/admin/state';
import { Alert, Button, StatusBadge } from '@spacecraft/shared/ui';
import { PlanPreview } from '../shared/plan-preview';

/** Room templates people can start a room from: built-ins (read-only) and admin-made ones. */
@Component({
  selector: 'sc-admin-templates-list',
  imports: [RouterLink, Alert, Button, StatusBadge, PlanPreview, LucidePlus],
  providers: [TemplatesAdminStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './admin-page.scss',
  template: `
    <div class="page">
      <header class="page__header">
        <div>
          <h1>Room templates</h1>
          <p class="sc-muted">Starting layouts for new rooms. Built-in templates cannot be changed.</p>
        </div>
        <a scButton routerLink="new"><svg lucidePlus aria-hidden="true"></svg> New template</a>
      </header>

      @if (store.error(); as error) {
        <sc-alert tone="danger">
          {{ error }}
          <button scButton="secondary" size="sm" type="button" (click)="store.load()">Try again</button>
        </sc-alert>
      }

      @if (store.loading() && store.templates().length === 0) {
        <p class="sc-muted" role="status">Loading templates…</p>
      } @else {
        <ul class="cards" aria-label="Room templates">
          @for (template of store.sorted(); track template.id) {
            <li class="card">
              <sc-plan-preview [geometry]="template.geometry" />
              <h2>
                <a [routerLink]="template.id">{{ template.name }}</a>
              </h2>
              @if (template.description) {
                <p class="sc-muted">{{ template.description }}</p>
              }
              <div class="card__meta">
                @if (template.isBuiltIn) {
                  <span class="tag">Built-in</span>
                }
                <sc-status-badge [tone]="template.isActive ? 'success' : 'neutral'">
                  {{ template.isActive ? 'Active' : 'Retired' }}
                </sc-status-badge>
              </div>
            </li>
          } @empty {
            <li class="sc-muted">No templates yet.</li>
          }
        </ul>
      }
    </div>
  `,
})
export class AdminTemplatesList implements OnInit {
  protected readonly store = inject(TemplatesAdminStore);

  ngOnInit(): void {
    void this.store.load();
  }
}
