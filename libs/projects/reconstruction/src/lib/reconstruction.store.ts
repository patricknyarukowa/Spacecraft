import { computed, inject } from '@angular/core';
import { patchState, signalStore, withComputed, withHooks, withMethods, withState } from '@ngrx/signals';
import { ApiError } from '@spacecraft/shared/data-access';
import type {
  AcceptReconstructionResponse,
  ProposedItem,
  ReconstructionResponse,
  StartReconstructionRequest,
} from '@spacecraft/shared/models';
import { ReconstructionApi } from './reconstruction-api';
import {
  type AcceptTarget,
  type ReviewChoices,
  WAITING_STATUSES,
  acceptRequest,
  initialChoices,
  isRunning,
  setGroup,
  swapItem,
  toggleItem,
  toggleOpening,
} from './reconstruction-model';

/** How often a running job is asked for news. The job's own progress reports move every few seconds. */
export const POLL_MS = 2000;

interface ReconstructionState {
  readonly roomId: string | null;
  readonly job: ReconstructionResponse | null;
  readonly choices: ReviewChoices | null;
  readonly loading: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  /** The server's error code for the last failure, e.g. `design_not_empty`, so the page can react. */
  readonly errorCode: string | null;
}

/**
 * One room's photo job (PLAN section 15.1): starts it, polls it while the server works, holds the review choices
 * and accepts the result. Provide it per page; polling stops when the page goes away.
 */
export const ReconstructionStore = signalStore(
  withState<ReconstructionState>({
    roomId: null,
    job: null,
    choices: null,
    loading: false,
    busy: false,
    error: null,
    errorCode: null,
  }),
  withComputed((store) => ({
    status: computed(() => store.job()?.status ?? null),
    running: computed(() => {
      const job = store.job();
      return job !== null && isRunning(job.status);
    }),
    check: computed(() => store.job()?.check ?? null),
    proposal: computed(() => store.job()?.proposal ?? null),
    /** Catalogue items for the proposal's suggestions, by id. */
    catalogue: computed(() => new Map((store.job()?.catalogue ?? []).map((c) => [c.id, c]))),
    keptCount: computed(() => store.choices()?.items.size ?? 0),
  })),
  withMethods((store, api = inject(ReconstructionApi)) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let generation = 0;

    const stopPolling = (): void => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    };

    const show = (job: ReconstructionResponse): void => {
      // Keep the user's review choices when the same job is fetched again.
      const sameReview = job.proposal !== null && store.job()?.id === job.id && store.choices() !== null;
      const choices = sameReview ? store.choices() : job.proposal ? initialChoices(job.proposal) : null;
      patchState(store, { job, choices });
      stopPolling();
      if (isRunning(job.status)) {
        const mine = generation;
        timer = setTimeout(() => void poll(mine), POLL_MS);
      }
    };

    const poll = async (mine: number): Promise<void> => {
      const id = store.job()?.id;
      if (!id || mine !== generation) return;
      try {
        const job = await api.get(id);
        if (mine === generation) show(job);
      } catch {
        // A dropped connection: try again on the next tick rather than giving up on the job.
        if (mine === generation) timer = setTimeout(() => void poll(mine), POLL_MS * 2);
      }
    };

    const fail = (error: unknown): void => {
      const apiError = ApiError.from(error);
      patchState(store, {
        busy: false,
        loading: false,
        error: apiError.userMessage,
        errorCode: apiError.code,
      });
    };

    return {
      /** Opens the room's latest job if it is still running or waiting for the user. */
      async load(roomId: string): Promise<void> {
        generation++;
        stopPolling();
        patchState(store, { roomId, job: null, choices: null, loading: true, error: null, errorCode: null });
        try {
          const [latest] = await api.list(roomId);
          if (latest && (isRunning(latest.status) || WAITING_STATUSES.includes(latest.status))) {
            show(await api.get(latest.id));
          }
          patchState(store, { loading: false });
        } catch (error) {
          fail(error);
        }
      },
      async start(request: StartReconstructionRequest): Promise<boolean> {
        const roomId = store.roomId();
        if (!roomId) return false;
        generation++;
        patchState(store, { busy: true, error: null, errorCode: null });
        try {
          show(await api.start(roomId, request));
          patchState(store, { busy: false });
          return true;
        } catch (error) {
          fail(error);
          return false;
        }
      },
      async buildAnyway(): Promise<void> {
        const id = store.job()?.id;
        if (!id) return;
        patchState(store, { busy: true, error: null, errorCode: null });
        try {
          show(await api.build(id));
          patchState(store, { busy: false });
        } catch (error) {
          fail(error);
        }
      },
      async cancel(): Promise<void> {
        const id = store.job()?.id;
        if (!id) return;
        patchState(store, { busy: true, error: null, errorCode: null });
        try {
          show(await api.cancel(id));
          patchState(store, { busy: false });
        } catch (error) {
          fail(error);
        }
      },
      /** Forgets the job on this page (it stays on the server until it expires); used for "Start again". */
      reset(): void {
        generation++;
        stopPolling();
        patchState(store, { job: null, choices: null, error: null, errorCode: null });
      },
      keep(item: ProposedItem, keep: boolean): void {
        const choices = store.choices();
        if (choices) patchState(store, { choices: toggleItem(choices, item, keep) });
      },
      swap(item: ProposedItem, catalogueItemId: string): void {
        const choices = store.choices();
        if (choices) patchState(store, { choices: swapItem(choices, item, catalogueItemId) });
      },
      keepOpening(id: string, keep: boolean): void {
        const choices = store.choices();
        if (choices) patchState(store, { choices: toggleOpening(choices, id, keep) });
      },
      /** Ticks or unticks every item, or every door and window. */
      keepAll(group: 'items' | 'openings', keep: boolean): void {
        const choices = store.choices();
        const proposal = store.job()?.proposal;
        if (choices && proposal) patchState(store, { choices: setGroup(choices, proposal, group, keep) });
      },
      /** Applies the review; null on failure (see `error` and `errorCode`, e.g. `design_not_empty`). */
      async accept(target: AcceptTarget): Promise<AcceptReconstructionResponse | null> {
        const job = store.job();
        const choices = store.choices();
        if (!job?.proposal || !choices) return null;
        patchState(store, { busy: true, error: null, errorCode: null });
        try {
          const result = await api.accept(job.id, acceptRequest(job.proposal, choices, target));
          patchState(store, { busy: false, job: { ...job, status: 'accepted' } });
          return result;
        } catch (error) {
          fail(error);
          return null;
        }
      },
      stopPolling,
    };
  }),
  withHooks({
    onDestroy(store) {
      store.stopPolling();
    },
  }),
);
