import '@angular/compiler';
import '@analogjs/vitest-angular/setup-snapshots';
import { setupTestBed } from '@analogjs/vitest-angular/setup-testbed';

setupTestBed();

// jsdom has no <dialog> behaviour; see the shim for what it covers.
import { installDialogShim } from '@spacecraft/shared/util/testing';
installDialogShim();
