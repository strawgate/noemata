import { setImmediate } from 'node:timers/promises';
import v8 from 'node:v8';
import {
  isMainThread,
  parentPort,
  receiveMessageOnPort,
  threadId,
  workerData,
  type MessagePort,
} from 'node:worker_threads';
import { THREAD_STATS_MESSAGE, type ThreadStatsSample } from './thread_stats_protocol.ts';
import { WorkerPoolError } from './worker_pool_error.ts';
import { SharedRecordRing } from './shared_record_ring.ts';
import { epochNow } from './worker_task_timing.ts';
import {
  COMPLETION_ID,
  COMPLETION_RUN_MS,
  COMPLETION_STARTED_AT,
  COMPLETION_STATUS,
  REQUEST_CONTROL,
  REQUEST_ID,
  REQUEST_KIND,
  requestState,
  STATUS_CONTROL_ERROR,
  STATUS_ERROR,
  STATUS_RESULT,
  STATUS_SKIPPED,
  TASK_QUEUED,
  TASK_STARTED,
  type NativeWorkerData,
  type NativeWorkerMessage,
  type NativeWorkerPayload,
} from './native_worker_ring.ts';
import type { WorkerResult } from './worker_result.ts';
import type {
  WorkerControls,
  WorkerEntry,
  WorkerEntryFactory,
  WorkerHandlers,
} from './worker_handlers.ts';

/** Minimum interval between thread samples after completed tasks. */
const SAMPLE_INTERVAL_MS = 1_000;

/**
 * Maximum time an idle thread blocks in `Atomics.wait` before returning to its
 * event loop. Waiting from the event loop at once cost about 3 µs more worker
 * CPU per task with one task in flight.
 */
const IDLE_BLOCK_MS = 100;

/**
 * Maximum interval between event-loop turns while a thread runs tasks back to
 * back. Without these turns, 300 GROUP BY tasks over distinct 32,768-row
 * inputs left process RSS about 100 MiB higher.
 */
const BUSY_YIELD_MS = 10;

/**
 * Number of request-ring checks before an idle thread parks. Spinning 2,000
 * checks saved about 3 µs of main-thread CPU per task with one task in flight,
 * cost 8 µs of worker CPU, and saved nothing with four tasks in flight.
 */
const IDLE_SPIN = 0;

/** The longest delay `setTimeout` accepts. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/**
 * Serves tasks and controls in ring order. An entry factory runs once with the
 * thread's resource data, before the thread reports ready; a throw fails the
 * thread's startup. After a control throws, the thread serves no further
 * request and waits for the pool to terminate it.
 */
export function serveNativeWorker(entry: WorkerEntry | WorkerEntryFactory): void {
  const data = workerData as Partial<NativeWorkerData> | null;
  if (
    isMainThread ||
    parentPort === null ||
    typeof data?.kind !== 'string' ||
    !(data.requests instanceof SharedArrayBuffer) ||
    !(data.completions instanceof SharedArrayBuffer) ||
    data.payloads === undefined ||
    data.results === undefined ||
    !('resources' in data)
  ) {
    throw new WorkerPoolError('Native worker entry must run in a nativeWorkerBackend thread');
  }
  const server = new NativeWorkerServer(
    typeof entry === 'function' ? entry(data.resources) : entry,
    {
      kind: data.kind,
      requests: SharedRecordRing.attach(data.requests),
      completions: SharedRecordRing.attach(data.completions),
      payloads: data.payloads,
      results: data.results,
      parent: parentPort,
    },
  );
  // A rejection is a protocol failure; it surfaces as the thread's `error` event.
  void server.serve();
}

class NativeWorkerServer {
  readonly #handlers: WorkerHandlers;
  readonly #controls: WorkerControls;
  readonly #kind: string;
  readonly #requests: SharedRecordRing;
  readonly #completions: SharedRecordRing;
  readonly #payloads: MessagePort;
  readonly #results: MessagePort;
  readonly #parent: MessagePort;
  #sampledAt = 0;
  #yieldedAt = 0;
  /** A task ran since the last sample. */
  #owed = false;

  constructor(
    entry: WorkerEntry,
    ports: {
      kind: string;
      requests: SharedRecordRing;
      completions: SharedRecordRing;
      payloads: MessagePort;
      results: MessagePort;
      parent: MessagePort;
    },
  ) {
    this.#handlers = entry.tasks;
    this.#controls = entry.controls;
    this.#kind = ports.kind;
    this.#requests = ports.requests;
    this.#completions = ports.completions;
    this.#payloads = ports.payloads;
    this.#results = ports.results;
    this.#parent = ports.parent;
  }

  async serve(): Promise<never> {
    // The first sample precedes the ready message on the same port.
    this.#sample();
    this.#parent.postMessage({ ready: true } satisfies NativeWorkerMessage);
    for (;;) {
      const at = this.#requests.peek();
      if (at < 0) {
        await this.#idle();
        continue;
      }
      if (performance.now() - this.#yieldedAt >= BUSY_YIELD_MS) {
        await setImmediate();
        this.#yieldedAt = performance.now();
      }
      const id = this.#requests.view.getUint32(at + REQUEST_ID, true);
      const payload = receiveMessageOnPort(this.#payloads)?.message as
        NativeWorkerPayload | undefined;
      if (payload === undefined) {
        throw new WorkerPoolError('Native worker request has no payload');
      }
      if (this.#requests.view.getUint32(at + REQUEST_KIND, true) === REQUEST_CONTROL) {
        if (!this.#control(id, payload)) {
          return this.#halt();
        }
        continue;
      }
      const state = requestState(at);
      if (
        Atomics.compareExchange(this.#requests.words, state, TASK_QUEUED, TASK_STARTED) !==
        TASK_QUEUED
      ) {
        this.#complete(id, STATUS_SKIPPED, 0, 0);
        continue;
      }
      const startedAt = epochNow();
      const started = performance.now();
      let result: WorkerResult<unknown>;
      try {
        const handler = Object.hasOwn(this.#handlers, payload.name)
          ? this.#handlers[payload.name]
          : undefined;
        if (handler === undefined) {
          throw new WorkerPoolError(`Unknown native worker handler: ${payload.name}`);
        }
        const output = handler(payload.value as never);
        result = output instanceof Promise ? await output : output;
      } catch (error) {
        this.#completeWithError(id, startedAt, performance.now() - started, error, STATUS_ERROR);
        continue;
      }
      const runMs = performance.now() - started;
      try {
        this.#results.postMessage(result.value, result.transferList);
      } catch (error) {
        this.#completeWithError(id, startedAt, runMs, error, STATUS_ERROR);
        continue;
      }
      this.#complete(id, STATUS_RESULT, startedAt, runMs);
    }
  }

  /** Runs a control and returns whether it completed without a throw. */
  #control(id: number, payload: NativeWorkerPayload): boolean {
    try {
      const control = Object.hasOwn(this.#controls, payload.name)
        ? this.#controls[payload.name]
        : undefined;
      if (control === undefined) {
        throw new WorkerPoolError(`Unknown native worker control: ${payload.name}`);
      }
      control(payload.value as never);
    } catch (error) {
      this.#completeWithError(id, 0, 0, error, STATUS_CONTROL_ERROR);
      return false;
    }
    this.#complete(id, STATUS_SKIPPED, 0, 0);
    return true;
  }

  /** Serves nothing until the pool terminates the thread; the timer keeps the thread alive. */
  async #halt(): Promise<never> {
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, MAX_TIMEOUT_MS));
    }
  }

  #completeWithError(
    id: number,
    startedAt: number,
    runMs: number,
    error: unknown,
    status: typeof STATUS_ERROR | typeof STATUS_CONTROL_ERROR,
  ): void {
    try {
      this.#results.postMessage(error);
    } catch {
      this.#results.postMessage(new WorkerPoolError('Worker threw a value that cannot be cloned'));
    }
    this.#complete(id, status, startedAt, runMs);
  }

  /**
   * Frees the request record before publishing its completion. The main
   * thread can reuse that request slot as soon as it drains the completion.
   */
  #complete(id: number, status: number, startedAt: number, runMs: number): void {
    const at = this.#completions.reserve();
    const { view } = this.#completions;
    view.setUint32(at + COMPLETION_ID, id, true);
    view.setUint32(at + COMPLETION_STATUS, status, true);
    view.setFloat64(at + COMPLETION_STARTED_AT, startedAt, true);
    view.setFloat64(at + COMPLETION_RUN_MS, runMs, true);
    this.#requests.consume();
    this.#completions.publish();
    if (status === STATUS_RESULT || status === STATUS_ERROR) {
      this.#owed = true;
      if (performance.now() - this.#sampledAt >= SAMPLE_INTERVAL_MS) {
        this.#sample();
      }
    }
  }

  /**
   * Waits for the next request. Blocks for up to {@link IDLE_BLOCK_MS}, then
   * waits from the event loop. Wakes when a sample is due.
   */
  async #idle(): Promise<void> {
    const idleSince = performance.now();
    for (;;) {
      const now = performance.now();
      if (this.#owed && now - this.#sampledAt >= SAMPLE_INTERVAL_MS) {
        this.#sample();
      }
      const sampleDue = this.#owed ? this.#sampledAt + SAMPLE_INTERVAL_MS : Infinity;
      const blockUntil = idleSince + IDLE_BLOCK_MS;
      const ready =
        now < blockUntil
          ? this.#requests.waitSync(IDLE_SPIN, Math.min(blockUntil, sampleDue) - now)
          : await this.#waitAsync(sampleDue - now);
      if (ready) {
        return;
      }
    }
  }

  /**
   * Resolves whether a request arrived within `timeoutMs`. The timer also
   * keeps the thread alive, because a pending `Atomics.waitAsync` does not.
   */
  async #waitAsync(timeoutMs: number): Promise<boolean> {
    const wake = this.#requests.waitAsync();
    if (wake === null) {
      return true;
    }
    let timer!: ReturnType<typeof setTimeout>;
    await new Promise((resolve) => {
      timer = setTimeout(resolve, Math.min(timeoutMs, MAX_TIMEOUT_MS));
      void wake.then(resolve);
    });
    clearTimeout(timer);
    this.#requests.unpark();
    return this.#requests.peek() >= 0;
  }

  #sample(): void {
    this.#sampledAt = performance.now();
    this.#owed = false;
    try {
      this.#parent.postMessage(sampleThreadStats(this.#kind) satisfies NativeWorkerMessage);
    } catch {
      // A closing parent port must not mask the task's result or error.
    }
  }
}

/** This thread's cumulative CPU time and current memory, labelled with its pool kind. */
function sampleThreadStats(kind: string): ThreadStatsSample {
  const cpu = process.threadCpuUsage();
  const heap = v8.getHeapStatistics();
  return {
    type: THREAD_STATS_MESSAGE,
    threadId,
    kind,
    cpu: { user: cpu.user, system: cpu.system },
    heap: { used: heap.used_heap_size, limit: heap.heap_size_limit },
    memory: { arrayBuffers: process.memoryUsage().arrayBuffers, external: heap.external_memory },
  };
}
