import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { Router } from '@angular/router';
import { IonBackButton, IonButtons, IonContent, IonHeader, IonTitle, IonToolbar } from '@ionic/angular';
import { type ComparePair, HouseCompare, IMAGE_SAVER } from '@spacecraft/planner/feature';
import { createImageShare } from './image-share';

/** `projects/:id/house/compare?a=&b=`: two versions of a house (Phase 14), shared with the web app. */
@Component({
  selector: 'sc-house-compare-page',
  imports: [IonHeader, IonToolbar, IonButtons, IonBackButton, IonTitle, IonContent, HouseCompare],
  providers: [{ provide: IMAGE_SAVER, useFactory: () => createImageShare() }],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ion-header class="ion-no-border">
      <ion-toolbar>
        <ion-buttons slot="start">
          <ion-back-button [defaultHref]="'/projects/' + id() + '/house'" />
        </ion-buttons>
        <ion-title>Compare versions</ion-title>
      </ion-toolbar>
    </ion-header>
    <ion-content class="ion-padding">
      @if (a() && b()) {
        <sc-house-compare [projectId]="id()" [a]="a()" [b]="b()" (picked)="show($event)" />
      } @else {
        <p>Choose two versions to compare in the house editor.</p>
      }
    </ion-content>
  `,
})
export class HouseComparePage {
  readonly id = input.required<string>();
  /** Query parameters (component input binding). */
  readonly a = input('');
  readonly b = input('');
  private readonly router = inject(Router);

  protected show(pair: ComparePair): void {
    void this.router.navigate([], { queryParams: { a: pair.a, b: pair.b }, replaceUrl: true });
  }
}
