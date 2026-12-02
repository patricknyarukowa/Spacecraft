import { ChangeDetectionStrategy, Component, DestroyRef, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
// Per-component entry points: the '@ionic/angular' barrel would pull every page's components into main.
import { IonApp } from '@ionic/angular/ion-app';
import { IonRouterOutlet } from '@ionic/angular/ion-router-outlet';
import { AuthService } from '@spacecraft/shared/data-access';

@Component({
  selector: 'sc-root',
  imports: [IonApp, IonRouterOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ion-app>
      <ion-router-outlet />
    </ion-app>
  `,
})
export class App {
  constructor() {
    const auth = inject(AuthService);
    const router = inject(Router);
    void auth.restore();
    // A refresh that fails mid-session (revoked, expired, account deactivated) returns the user to sign-in.
    auth.sessionEnded.pipe(takeUntilDestroyed(inject(DestroyRef))).subscribe((reason) => {
      if (reason === 'expired') {
        void router.navigate(['/login'], { queryParams: { reason: 'expired' }, replaceUrl: true });
      }
    });
  }
}
