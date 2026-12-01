import { ChangeDetectionStrategy, Component, OnInit, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { HealthService, type ApiHealth } from '@spacecraft/shared/data-access';
import { Button, StatusBadge, type StatusTone } from '@spacecraft/shared/ui';

const HEALTH_LABEL: Record<ApiHealth, string> = {
  unknown: 'Checking service…',
  online: 'All systems normal',
  degraded: 'Service degraded',
  offline: 'Service unreachable',
};

const HEALTH_TONE: Record<ApiHealth, StatusTone> = {
  unknown: 'neutral',
  online: 'success',
  degraded: 'warning',
  offline: 'danger',
};

@Component({
  selector: 'sc-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, Button, StatusBadge],
  templateUrl: './app.html',
  styleUrl: './app.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class App implements OnInit {
  protected readonly health = inject(HealthService);
  protected readonly year = new Date().getFullYear();
  protected readonly healthLabel = HEALTH_LABEL;
  protected readonly healthTone = HEALTH_TONE;

  ngOnInit(): void {
    this.health.start(60_000);
  }
}
