import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  OnInit,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { LucideArrowDown, LucideArrowUp, LucideArrowUpDown, LucideRefreshCw } from '@lucide/angular';
import {
  AdminUsersStore,
  generateTemporaryPassword,
  type AdminUserQuery,
  type AdminUserSort,
} from '@spacecraft/admin/state';
import { ApiError, AuthService } from '@spacecraft/shared/data-access';
import type { AdminUserSummary, UserStatus } from '@spacecraft/shared/models';
import {
  Alert,
  Button,
  ConfirmDialog,
  FormField,
  Input,
  Pagination,
  StatusBadge,
} from '@spacecraft/shared/ui';

const SEARCH_DEBOUNCE_MS = 300;

/** Users: search, filter, sort and page; deactivate/activate; reset email; temporary password (CLAUDE.md §3). */
@Component({
  selector: 'sc-admin-users',
  imports: [
    DatePipe,
    RouterLink,
    Alert,
    Button,
    ConfirmDialog,
    FormField,
    Input,
    Pagination,
    StatusBadge,
    LucideArrowUp,
    LucideArrowDown,
    LucideArrowUpDown,
    LucideRefreshCw,
  ],
  providers: [AdminUsersStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './admin-page.scss',
  template: `
    <div class="page">
      <header class="page__header">
        <div>
          <h1>Users</h1>
          <p class="sc-muted">
            Everyone registered with Spacecraft. Every action here is recorded in the audit log.
          </p>
        </div>
      </header>

      <form class="sc-toolbar" role="search" aria-label="Filter users" (submit)="$event.preventDefault()">
        <sc-form-field class="sc-toolbar__grow" label="Search by name or email">
          <input
            scInput
            type="search"
            maxlength="100"
            autocomplete="off"
            [value]="store.query().search ?? ''"
            (input)="search($any($event.target).value)"
          />
        </sc-form-field>
        <sc-form-field label="Status">
          <select scInput (change)="filterStatus($any($event.target).value)">
            <option value="">All</option>
            <option value="active">Active</option>
            <option value="deactivated">Deactivated</option>
          </select>
        </sc-form-field>
        <sc-form-field label="Role">
          <select scInput (change)="filterRole($any($event.target).value)">
            <option value="">All</option>
            <option value="User">User</option>
            <option value="Admin">Admin</option>
          </select>
        </sc-form-field>
      </form>

      @if (problem()) {
        <sc-alert tone="danger">{{ problem() }}</sc-alert>
      } @else if (notice()) {
        <sc-alert tone="success">{{ notice() }}</sc-alert>
      }
      @if (store.error(); as error) {
        <sc-alert tone="danger">
          {{ error }}
          <button scButton="secondary" size="sm" type="button" (click)="store.load()">Try again</button>
        </sc-alert>
      }

      <div class="sc-table-wrap" tabindex="0" role="region" aria-labelledby="users-caption">
        <table class="sc-table" [attr.aria-busy]="store.loading()">
          <caption id="users-caption" class="sc-visually-hidden">
            Registered users
          </caption>
          <thead>
            <tr>
              <th scope="col" [attr.aria-sort]="ariaSort('name')">
                <button class="sc-sort" type="button" (click)="sortBy('name')">
                  Name
                  @switch (sortIcon('name')) {
                    @case ('up') {
                      <svg lucideArrowUp aria-hidden="true"></svg>
                    }
                    @case ('down') {
                      <svg lucideArrowDown aria-hidden="true"></svg>
                    }
                    @default {
                      <svg lucideArrowUpDown aria-hidden="true"></svg>
                    }
                  }
                </button>
              </th>
              <th scope="col">Role</th>
              <th scope="col">Status</th>
              <th scope="col" [attr.aria-sort]="ariaSort('createdAt')">
                <button class="sc-sort" type="button" (click)="sortBy('createdAt')">
                  Joined
                  @switch (sortIcon('createdAt')) {
                    @case ('up') {
                      <svg lucideArrowUp aria-hidden="true"></svg>
                    }
                    @case ('down') {
                      <svg lucideArrowDown aria-hidden="true"></svg>
                    }
                    @default {
                      <svg lucideArrowUpDown aria-hidden="true"></svg>
                    }
                  }
                </button>
              </th>
              <th scope="col" [attr.aria-sort]="ariaSort('lastLoginAt')">
                <button class="sc-sort" type="button" (click)="sortBy('lastLoginAt')">
                  Last sign-in
                  @switch (sortIcon('lastLoginAt')) {
                    @case ('up') {
                      <svg lucideArrowUp aria-hidden="true"></svg>
                    }
                    @case ('down') {
                      <svg lucideArrowDown aria-hidden="true"></svg>
                    }
                    @default {
                      <svg lucideArrowUpDown aria-hidden="true"></svg>
                    }
                  }
                </button>
              </th>
              <th scope="col" class="sc-table__actions"><span class="sc-visually-hidden">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            @for (user of store.items(); track user.id) {
              <tr [attr.data-user]="user.email">
                <td>
                  <div class="cell-primary">
                    <strong>
                      {{ user.displayName }}
                      @if (isSelf(user)) {
                        <span class="tag">You</span>
                      }
                    </strong>
                    <span>{{ user.email }}</span>
                  </div>
                </td>
                <td>{{ user.roles.join(', ') }}</td>
                <td>
                  <div class="flags">
                    <sc-status-badge [tone]="user.status === 'active' ? 'success' : 'danger'">
                      {{ user.status === 'active' ? 'Active' : 'Deactivated' }}
                    </sc-status-badge>
                    @if (!user.emailConfirmed) {
                      <span class="tag">Email unconfirmed</span>
                    }
                    @if (user.mustChangePassword) {
                      <span class="tag">Must change password</span>
                    }
                    @if (user.isLockedOut) {
                      <span class="tag">Locked out</span>
                    }
                  </div>
                </td>
                <td class="sc-table__nowrap">{{ user.createdAt | date: 'd MMM y' }}</td>
                <td class="sc-table__nowrap">
                  {{ user.lastLoginAt ? (user.lastLoginAt | date: 'd MMM y, HH:mm') : 'Never' }}
                </td>
                <td class="sc-table__actions">
                  <div class="row-actions" role="group" [attr.aria-label]="'Actions for ' + user.email">
                    @if (!isSelf(user)) {
                      @if (user.status === 'active') {
                        <button
                          scButton="ghost"
                          size="sm"
                          type="button"
                          [disabled]="store.busyUserId() === user.id"
                          (click)="deactivate(user)"
                        >
                          Deactivate
                        </button>
                        <button
                          scButton="ghost"
                          size="sm"
                          type="button"
                          [disabled]="store.busyUserId() === user.id"
                          (click)="sendReset(user)"
                        >
                          Send reset email
                        </button>
                        <button
                          scButton="ghost"
                          size="sm"
                          type="button"
                          [disabled]="store.busyUserId() === user.id"
                          (click)="openTemporary(user)"
                        >
                          Set temporary password
                        </button>
                        @if (user.twoFactorEnabled) {
                          <button
                            scButton="ghost"
                            size="sm"
                            type="button"
                            [disabled]="store.busyUserId() === user.id"
                            (click)="disableTwoFactor(user)"
                          >
                            Turn off two-step verification
                          </button>
                        }
                      } @else {
                        <button
                          scButton="secondary"
                          size="sm"
                          type="button"
                          [disabled]="store.busyUserId() === user.id"
                          (click)="activate(user)"
                        >
                          Activate
                        </button>
                      }
                    }
                    <a
                      scButton="ghost"
                      size="sm"
                      routerLink="../audit-log"
                      [queryParams]="{ targetId: user.id }"
                    >
                      Activity
                    </a>
                  </div>
                </td>
              </tr>
            } @empty {
              <tr>
                <td class="sc-table__empty" colspan="6">
                  {{ store.loading() ? 'Loading users…' : 'No users match these filters.' }}
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>

      <sc-pagination
        label="Users pages"
        [page]="store.page()"
        [pageSize]="store.pageSize()"
        [total]="store.total()"
        (pageChange)="store.goToPage($event)"
      />
    </div>

    <sc-confirm-dialog
      #confirmDeactivate
      heading="Deactivate this account?"
      confirmLabel="Deactivate"
      tone="danger"
    >
      <p>
        <strong>{{ target()?.email }}</strong> will be signed out on every device at once and will not be able
        to sign in until an admin activates the account again. Their projects are kept.
      </p>
    </sc-confirm-dialog>

    <sc-confirm-dialog #confirmActivate heading="Activate this account?" confirmLabel="Activate">
      <p>
        <strong>{{ target()?.email }}</strong> will be able to sign in again.
      </p>
    </sc-confirm-dialog>

    <sc-confirm-dialog
      #confirmTwoFactor
      heading="Turn off two-step verification?"
      confirmLabel="Turn off"
      tone="danger"
    >
      <p>
        Only for someone who has lost their phone and their recovery codes. Confirm who is asking another way
        first. <strong>{{ target()?.email }}</strong> will be signed out everywhere and emailed, and can set
        it up again from their account.
      </p>
    </sc-confirm-dialog>

    <sc-confirm-dialog #confirmReset heading="Send a password reset email?" confirmLabel="Send email">
      <p>
        <strong>{{ target()?.email }}</strong> will receive a single-use link, valid for a limited time, to
        choose a new password. Their current password keeps working until they do.
      </p>
    </sc-confirm-dialog>

    <dialog
      #temporaryDialog
      class="sc-dialog--wide"
      aria-labelledby="temporary-title"
      (close)="closeTemporary()"
    >
      <form class="sc-dialog__body sc-form" (submit)="$event.preventDefault(); submitTemporary()" novalidate>
        <h2 id="temporary-title">Set a temporary password</h2>
        <p>
          For <strong>{{ target()?.email }}</strong>. They are signed out everywhere and must choose a new
          password when they next sign in.
        </p>
        <sc-alert tone="info">
          Give this password to them through a different channel, such as a phone call. It is not shown again
          and is never emailed.
        </sc-alert>
        @if (temporaryError()) {
          <sc-alert tone="danger">{{ temporaryError() }}</sc-alert>
        }
        <sc-form-field
          label="Temporary password"
          hint="Generated randomly on this device. You can type your own."
        >
          <div class="secret">
            <input
              scInput
              type="text"
              autocomplete="off"
              spellcheck="false"
              minlength="12"
              maxlength="128"
              [value]="temporaryPassword()"
              (input)="temporaryPassword.set($any($event.target).value)"
            />
            <button
              scButton="secondary"
              size="sm"
              type="button"
              (click)="regenerate()"
              aria-label="Generate another"
            >
              <svg lucideRefreshCw aria-hidden="true"></svg>
            </button>
          </div>
        </sc-form-field>
        <div class="sc-dialog__actions">
          <button scButton type="submit" [disabled]="temporaryBusy() || temporaryPassword().length < 12">
            {{ temporaryBusy() ? 'Setting…' : 'Set password' }}
          </button>
          <button scButton="ghost" type="button" (click)="copyTemporary()">
            {{ copied() ? 'Copied' : 'Copy' }}
          </button>
          <button scButton="ghost" type="button" (click)="temporaryDialog.close()">Cancel</button>
        </div>
      </form>
    </dialog>
  `,
})
export class AdminUsers implements OnInit {
  protected readonly store = inject(AdminUsersStore);
  private readonly auth = inject(AuthService);

  protected readonly notice = signal<string | null>(null);
  protected readonly problem = signal<string | null>(null);
  protected readonly target = signal<AdminUserSummary | null>(null);
  protected readonly temporaryPassword = signal('');
  protected readonly temporaryError = signal<string | null>(null);
  protected readonly temporaryBusy = signal(false);
  protected readonly copied = signal(false);

  private readonly confirmDeactivate = viewChild.required<ConfirmDialog>('confirmDeactivate');
  private readonly confirmActivate = viewChild.required<ConfirmDialog>('confirmActivate');
  private readonly confirmReset = viewChild.required<ConfirmDialog>('confirmReset');
  private readonly confirmTwoFactor = viewChild.required<ConfirmDialog>('confirmTwoFactor');
  private readonly temporaryDialog = viewChild.required<ElementRef<HTMLDialogElement>>('temporaryDialog');
  private searchTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.searchTimer));
  }

  ngOnInit(): void {
    void this.store.load();
  }

  protected isSelf(user: AdminUserSummary): boolean {
    return this.auth.user()?.id === user.id;
  }

  protected search(value: string): void {
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(
      () => void this.store.setQuery({ search: value.trim() || null }),
      SEARCH_DEBOUNCE_MS,
    );
  }

  protected filterStatus(value: string): void {
    void this.store.setQuery({ status: (value || null) as UserStatus | null });
  }

  protected filterRole(value: string): void {
    void this.store.setQuery({ role: value || null });
  }

  protected sortBy(field: AdminUserSort): void {
    const current = this.store.query().sort;
    // Dates start newest-first, text A to Z; a second click reverses.
    const firstDirection: AdminUserQuery['sort'] =
      field === 'createdAt' || field === 'lastLoginAt' ? `-${field}` : field;
    const next: AdminUserQuery['sort'] =
      current === field ? `-${field}` : current === `-${field}` ? field : firstDirection;
    void this.store.setQuery({ sort: next });
  }

  protected ariaSort(field: AdminUserSort): 'ascending' | 'descending' | 'none' {
    const current = this.store.query().sort;
    return current === field ? 'ascending' : current === `-${field}` ? 'descending' : 'none';
  }

  protected sortIcon(field: AdminUserSort): 'up' | 'down' | 'none' {
    const sort = this.ariaSort(field);
    return sort === 'ascending' ? 'up' : sort === 'descending' ? 'down' : 'none';
  }

  protected async deactivate(user: AdminUserSummary): Promise<void> {
    this.target.set(user);
    if (await this.confirmDeactivate().ask()) {
      await this.run(
        () => this.store.deactivate(user.id),
        `${user.email} has been deactivated and signed out everywhere.`,
      );
    }
  }

  protected async activate(user: AdminUserSummary): Promise<void> {
    this.target.set(user);
    if (await this.confirmActivate().ask()) {
      await this.run(() => this.store.activate(user.id), `${user.email} can sign in again.`);
    }
  }

  protected async disableTwoFactor(user: AdminUserSummary): Promise<void> {
    this.target.set(user);
    if (await this.confirmTwoFactor().ask()) {
      await this.run(
        () => this.store.disableTwoFactor(user.id),
        `Two-step verification is off for ${user.email}, who has been signed out everywhere.`,
      );
    }
  }

  protected async sendReset(user: AdminUserSummary): Promise<void> {
    this.target.set(user);
    if (await this.confirmReset().ask()) {
      await this.run(
        () => this.store.sendPasswordReset(user.id),
        `A password reset email is on its way to ${user.email}.`,
      );
    }
  }

  protected openTemporary(user: AdminUserSummary): void {
    this.target.set(user);
    this.temporaryPassword.set(generateTemporaryPassword());
    this.temporaryDialog().nativeElement.showModal();
  }

  protected regenerate(): void {
    this.temporaryPassword.set(generateTemporaryPassword());
    this.copied.set(false);
  }

  protected async copyTemporary(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.temporaryPassword());
      this.copied.set(true);
    } catch {
      this.temporaryError.set(
        'Copying is blocked in this browser. Select the password and copy it yourself.',
      );
    }
  }

  protected async submitTemporary(): Promise<void> {
    const user = this.target();
    if (!user || this.temporaryBusy()) {
      return;
    }
    this.temporaryBusy.set(true);
    this.temporaryError.set(null);
    try {
      await this.store.setTemporaryPassword(user.id, this.temporaryPassword());
      this.temporaryDialog().nativeElement.close();
      this.problem.set(null);
      this.notice.set(
        `Temporary password set for ${user.email}. They must choose a new one when they next sign in.`,
      );
    } catch (e) {
      const error = ApiError.from(e);
      this.temporaryError.set(error.fieldError('temporaryPassword') ?? error.userMessage);
    } finally {
      this.temporaryBusy.set(false);
    }
  }

  /** The password is dropped from memory as soon as the dialog closes, whatever the outcome. */
  protected closeTemporary(): void {
    this.temporaryPassword.set('');
    this.temporaryError.set(null);
    this.copied.set(false);
  }

  private async run(action: () => Promise<void>, success: string): Promise<void> {
    this.notice.set(null);
    this.problem.set(null);
    try {
      await action();
      this.notice.set(success);
    } catch (e) {
      this.problem.set(ApiError.from(e).userMessage);
    }
  }
}
