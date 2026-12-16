// Bounded task queue: at most maxConcurrent tasks run at once, the
// rest wait FIFO. Used by the MCP server so one slow tool call (a
// 500-row batch against a lagging provider) no longer head-of-line
// blocks every later call, while upstream load stays bounded.
// A rejected task rejects only its own promise; the queue keeps
// draining. maxConcurrent is clamped to 1..64, invalid -> 4.
export class QueueFullError extends Error {
  constructor(maxPending) {
    super(`task queue full: ${maxPending} pending call(s) already waiting; retry later`);
    this.name = "QueueFullError"; this.code = "queue_full"; this.maxPending = maxPending;
  }
}
export function createTaskQueue({ maxConcurrent = 4, maxPending = 64 } = {}) {
  const limit = Number.isFinite(maxConcurrent)
    ? Math.min(64, Math.max(1, Math.floor(maxConcurrent))) : 4;
  // Pending cap: an unbounded waiting list is unbounded memory (each
  // entry pins its arguments, e.g. a 500-row batch). Beyond the cap,
  // run() rejects immediately with QueueFullError instead of queueing.
  const pendingLimit = Number.isFinite(maxPending)
    ? Math.min(10000, Math.max(0, Math.floor(maxPending))) : 64;
  let active = 0;
  const waiting = [];
  const pump = () => {
    while (active < limit && waiting.length) {
      const job = waiting.shift();
      active++;
      Promise.resolve().then(job.fn).then(
        (v) => { active--; job.resolve(v); pump(); },
        (e) => { active--; job.reject(e); pump(); });
    }
  };
  return {
    run(fn) {
      // A slot that can start immediately never counts as pending.
      if (active >= limit && waiting.length >= pendingLimit)
        return Promise.reject(new QueueFullError(pendingLimit));
      return new Promise((resolve, reject) => {
        waiting.push({ fn, resolve, reject });
        pump();
      });
    },
    get active() { return active; },
    get pending() { return waiting.length; },
    get limit() { return limit; },
    get maxPending() { return pendingLimit; },
  };
}

// Promise-chain mutex for critical sections that must not interleave
// (MCP signing handoff anti-replay). Errors do not poison the chain.
export function createMutex() {
  let chain = Promise.resolve();
  return {
    run(fn) {
      const result = chain.then(fn, fn);
      chain = result.then(() => {}, () => {});
      return result;
    },
  };
}
