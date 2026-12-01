import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LucideCamera, LucidePaintRoller, LucideRuler } from '@lucide/angular';
import { Button } from '@spacecraft/shared/ui';
import { HeroIllustration } from './hero-illustration';

interface Step {
  readonly number: string;
  readonly title: string;
  readonly body: string;
  readonly icon: 'camera' | 'ruler' | 'roller';
}

interface Persona {
  readonly title: string;
  readonly body: string;
}

@Component({
  selector: 'sc-landing',
  imports: [RouterLink, Button, HeroIllustration, LucideCamera, LucideRuler, LucidePaintRoller],
  templateUrl: './landing.html',
  styleUrl: './landing.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Landing {
  protected readonly steps: readonly Step[] = [
    {
      number: '01',
      title: 'Capture',
      body: 'Photograph each wall with your phone, or upload photos you already have.',
      icon: 'camera',
    },
    {
      number: '02',
      title: 'Model',
      body: 'Trace the floor plan, type the real dimensions and mark the doors and windows. Your photos stay beside you for reference.',
      icon: 'ruler',
    },
    {
      number: '03',
      title: 'Redesign',
      body: 'Paint walls, change floors and arrange furniture. Save proposals and compare them side by side.',
      icon: 'roller',
    },
  ];

  protected readonly personas: readonly Persona[] = [
    {
      title: 'Architects',
      body: 'Capture an existing layout quickly and use it as the base for a renovation proposal.',
    },
    {
      title: 'Designers & renovators',
      body: 'Keep an accurate “before” model of the room and iterate on top of it.',
    },
    {
      title: 'Decorators',
      body: 'Try colours, finishes and arrangements, then show your client exactly how it will look.',
    },
    {
      title: 'Moving home',
      body: 'Work out where the bed, sofa and fridge go, and what colour the walls should be, before moving day.',
    },
  ];
}
