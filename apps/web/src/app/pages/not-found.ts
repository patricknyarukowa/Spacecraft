import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Button } from '@spacecraft/shared/ui';

@Component({
  selector: 'sc-not-found',
  imports: [RouterLink, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './page.scss',
  template: `
    <div class="sc-container page">
      <p class="sc-eyebrow">404</p>
      <h1>This room doesn't exist.</h1>
      <p>The page you were looking for has moved, or never existed.</p>
      <div><a scButton routerLink="/">Back to home</a></div>
    </div>
  `,
})
export class NotFound {}
