import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { Router } from '@angular/router';
import { IonBackButton, IonButtons, IonContent, IonHeader, IonTitle, IonToolbar } from '@ionic/angular';
import { DesignCompare, IMAGE_SAVER, type ComparePair } from '@spacecraft/planner/feature';
import { createImageShare } from './image-share';

/** `compare?a=&b=`: two designs of a room compared (Phase 7), shared with the web app. Exports open the share sheet. */
@Component({
  selector: 'sc-compare-page',
  imports: [IonHeader, IonToolbar, IonButtons, IonBackButton, IonTitle, IonContent, DesignCompare],
  providers: [{ provide: IMAGE_SAVER, useFactory: () => createImageShare() }],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ion-header class="ion-no-border">
      <ion-toolbar>
        <ion-buttons slot="start">
          <ion-back-button defaultHref="/" />
        </ion-buttons>
        <ion-title>Compare designs</ion-title>
      </ion-toolbar>
    </ion-header>
    <ion-content class="ion-padding">
      @if (a() && b()) {
        <sc-design-compare [a]="a()" [b]="b()" (picked)="show($event)" />
      } @else {
        <p>Choose two designs to compare from a room's page.</p>
      }
    </ion-content>
  `,
})
export class ComparePage {
  /** Query parameters (component input binding). */
  readonly a = input('');
  readonly b = input('');
  private readonly router = inject(Router);

  protected show(pair: ComparePair): void {
    void this.router.navigate([], { queryParams: { a: pair.a, b: pair.b }, replaceUrl: true });
  }
}
