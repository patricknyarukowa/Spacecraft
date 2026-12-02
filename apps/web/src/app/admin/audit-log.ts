import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnInit,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { AuditLogStore, type AuditLogQuery } from '@spacecraft/admin/state';
import type { AuditLogEntry, AuditOutcome } from '@spacecraft/shared/models';
import {
  Alert,
  Button,
  FormField,
  Input,
  Pagination,
  StatusBadge,
  type StatusTone,
} from '@spacecraft/shared/ui';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const OUTCOME_TONE: Record<AuditOutcome, StatusTone> = {
  success: 'success',
  denied: 'warning',
  failed: 'danger',
};
const OUTCOME_LABEL: Record<AuditOutcome, string> = {
  success: 'Success',
  denied: 'Denied',
  failed: 'Failed',
};

/** `2026-12-02` (a date input value, local time) to the start or end of that day as an ISO instant. */
export function dayBoundary(value: string, edge: 'start' | 'end'): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }
  const [year, month, day] = value.split('-').map(Number);
  const date =
    edge === 'start' ? new Date(year, month - 1, day) : new Date(year, month - 1, day + 1, 0, 0, 0, -1);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Pretty-prints the stored details for reading; shown as text, never as HTML. */
export function formatDetails(json: string | null): string {
  if (!json) {
    return 'No details recorded.';
  }
  try {
    return JSON.stringify(JSON.parse(json), null, 2);
  } catch {
    return json;
  }
}

/** Read-only audit trail: admin actions and sensitive user actions, newest first (CLAUDE.md §7, A09). */
@Component({
  selector: 'sc-admin-audit-log',
  imports: [DatePipe, Alert, Button, FormField, Input, Pagination, StatusBadge],
  providers: [AuditLogStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './admin-page.scss',
  template: `
    <div class="page">
      <header class="page__header">
        <div>
          <h1>Audit log</h1>
          <p class="sc-muted">Who did what, and when. Entries cannot be edited or deleted here.</p>
        </div>
      </header>

      <form class="sc-toolbar" aria-label="Filter the audit log" (submit)="$event.preventDefault(); apply()">
        <sc-form-field label="Action">
          <select
            scInput
            [value]="draft().action ?? ''"
            (change)="patch({ action: $any($event.target).value || null })"
          >
            <option value="">Any action</option>
            @for (action of store.filters().actions; track action) {
              <option [value]="action">{{ action }}</option>
            }
          </select>
        </sc-form-field>
        <sc-form-field label="Target type">
          <select
            scInput
            [value]="draft().targetType ?? ''"
            (change)="patch({ targetType: $any($event.target).value || null })"
          >
            <option value="">Any target</option>
            @for (type of store.filters().targetTypes; track type) {
              <option [value]="type">{{ type }}</option>
            }
          </select>
        </sc-form-field>
        <sc-form-field label="Target id" [optional]="true">
          <input
            scInput
            type="text"
            maxlength="64"
            autocomplete="off"
            spellcheck="false"
            [value]="draft().targetId ?? ''"
            (input)="patch({ targetId: $any($event.target).value.trim() || null })"
          />
        </sc-form-field>
        <sc-form-field label="Actor id" [optional]="true" [error]="actorError()">
          <input
            scInput
            type="text"
            maxlength="36"
            autocomplete="off"
            spellcheck="false"
            [value]="draft().actorUserId ?? ''"
            (input)="patch({ actorUserId: $any($event.target).value.trim() || null })"
          />
        </sc-form-field>
        <sc-form-field label="From" [optional]="true">
          <input scInput type="date" [value]="fromDay()" (change)="fromDay.set($any($event.target).value)" />
        </sc-form-field>
        <sc-form-field label="To" [optional]="true" [error]="rangeError()">
          <input scInput type="date" [value]="toDay()" (change)="toDay.set($any($event.target).value)" />
        </sc-form-field>
        <div class="actions">
          <button scButton type="submit">Apply filters</button>
          <button scButton="ghost" type="button" (click)="clear()">Clear</button>
        </div>
      </form>

      @if (store.error(); as error) {
        <sc-alert tone="danger">
          {{ error }}
          <button scButton="secondary" size="sm" type="button" (click)="store.load()">Try again</button>
        </sc-alert>
      }

      <div class="sc-table-wrap" tabindex="0" role="region" aria-labelledby="audit-caption">
        <table class="sc-table" [attr.aria-busy]="store.loading()">
          <caption id="audit-caption" class="sc-visually-hidden">
            Audit log entries, newest first
          </caption>
          <thead>
            <tr>
              <th scope="col">When</th>
              <th scope="col">Actor</th>
              <th scope="col">Action</th>
              <th scope="col">Target</th>
              <th scope="col">Outcome</th>
              <th scope="col">IP address</th>
              <th scope="col" class="sc-table__actions"><span class="sc-visually-hidden">Details</span></th>
            </tr>
          </thead>
          <tbody>
            @for (entry of store.items(); track entry.id) {
              <tr>
                <td class="sc-table__nowrap">{{ entry.occurredAt | date: 'd MMM y, HH:mm:ss' }}</td>
                <td>
                  @if (entry.actorUserId) {
                    <button class="link-button" type="button" (click)="filterActor(entry.actorUserId)">
                      {{ entry.actorEmail ?? entry.actorUserId }}
                    </button>
                  } @else {
                    <span class="sc-muted">System</span>
                  }
                </td>
                <td>
                  <span class="mono">{{ entry.action }}</span>
                </td>
                <td>
                  <div class="cell-primary">
                    <strong>{{ entry.targetType }}</strong>
                    @if (entry.targetId) {
                      <span class="mono">{{ entry.targetId }}</span>
                    }
                  </div>
                </td>
                <td>
                  <sc-status-badge [tone]="outcomeTone[entry.outcome]">{{
                    outcomeLabel[entry.outcome]
                  }}</sc-status-badge>
                </td>
                <td class="mono">{{ entry.ipAddress ?? '—' }}</td>
                <td class="sc-table__actions">
                  <button scButton="ghost" size="sm" type="button" (click)="showDetails(entry)">
                    Details
                  </button>
                </td>
              </tr>
            } @empty {
              <tr>
                <td class="sc-table__empty" colspan="7">
                  {{ store.loading() ? 'Loading entries…' : 'No entries match these filters.' }}
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>

      <sc-pagination
        label="Audit log pages"
        [page]="store.page()"
        [pageSize]="store.pageSize()"
        [total]="store.total()"
        (pageChange)="store.goToPage($event)"
      />
    </div>

    <dialog #detailsDialog class="sc-dialog--wide" aria-labelledby="details-title">
      <div class="sc-dialog__body">
        <h2 id="details-title">{{ selected()?.action }}</h2>
        <p class="sc-muted">{{ selected()?.occurredAt | date: 'd MMM y, HH:mm:ss' }}</p>
        <pre class="details">{{ details() }}</pre>
        <div class="sc-dialog__actions">
          <button scButton="secondary" type="button" autofocus (click)="detailsDialog.close()">Close</button>
        </div>
      </div>
    </dialog>
  `,
})
export class AdminAuditLog implements OnInit {
  protected readonly store = inject(AuditLogStore);
  private readonly route = inject(ActivatedRoute);
  private readonly detailsDialog = viewChild.required<ElementRef<HTMLDialogElement>>('detailsDialog');

  protected readonly outcomeTone = OUTCOME_TONE;
  protected readonly outcomeLabel = OUTCOME_LABEL;
  protected readonly draft = signal<AuditLogQuery>({});
  protected readonly fromDay = signal('');
  protected readonly toDay = signal('');
  protected readonly submitted = signal(false);
  protected readonly selected = signal<AuditLogEntry | null>(null);
  protected readonly details = signal('');

  ngOnInit(): void {
    void this.store.loadFilters();
    // Deep links from the users table: ?targetId=… or ?actorUserId=…
    const params = this.route.snapshot.queryParamMap;
    const targetId = params.get('targetId');
    const actorUserId = params.get('actorUserId');
    this.draft.set({
      targetId: targetId && targetId.length <= 64 ? targetId : null,
      actorUserId: actorUserId && GUID.test(actorUserId) ? actorUserId : null,
    });
    void this.store.setQuery(this.draft());
  }

  protected patch(changes: Partial<AuditLogQuery>): void {
    this.draft.update((d) => ({ ...d, ...changes }));
  }

  protected actorError(): string | null {
    const actor = this.draft().actorUserId;
    return this.submitted() && actor && !GUID.test(actor)
      ? 'Paste a user id, for example from the users table.'
      : null;
  }

  protected rangeError(): string | null {
    const from = dayBoundary(this.fromDay(), 'start');
    const to = dayBoundary(this.toDay(), 'end');
    return this.submitted() && from && to && from > to ? 'The end date is before the start date.' : null;
  }

  protected apply(): void {
    this.submitted.set(true);
    if (this.actorError() || this.rangeError()) {
      return;
    }
    void this.store.setQuery({
      ...this.draft(),
      from: dayBoundary(this.fromDay(), 'start'),
      to: dayBoundary(this.toDay(), 'end'),
    });
  }

  protected clear(): void {
    this.submitted.set(false);
    this.draft.set({});
    this.fromDay.set('');
    this.toDay.set('');
    void this.store.setQuery({
      actorUserId: null,
      action: null,
      targetType: null,
      targetId: null,
      from: null,
      to: null,
    });
  }

  protected filterActor(actorUserId: string): void {
    this.patch({ actorUserId });
    this.apply();
  }

  protected showDetails(entry: AuditLogEntry): void {
    this.selected.set(entry);
    this.details.set(formatDetails(entry.detailsJson));
    this.detailsDialog().nativeElement.showModal();
  }
}
