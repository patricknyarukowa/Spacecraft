// jsdom has no <dialog> behaviour; see the shim for what it covers.
import { installDialogShim } from '@spacecraft/shared/util/testing';

installDialogShim();
