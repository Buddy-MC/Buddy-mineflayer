// SPDX-License-Identifier: LGPL-3.0-only
// Ported from buddy-api/common/src/main/java/com/buddymc/buddy/msp/MspTasks.java.

export const TaskState = Object.freeze({
  QUEUED: 'queued',
  RUNNING: 'running',
  DONE: 'done',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
  STALLED: 'stalled',
});

const TERMINAL = new Set([TaskState.DONE, TaskState.FAILED, TaskState.CANCELLED]);

/** Per-buddy FIFO worker; heartbeat, stalled detection, cancellation, recent tasks. */
export class TaskQueue {
  constructor({ bodyFor, publisher, nameOf, stallAfterMs, autoCancelMs, log }) {
    this.bodyFor = bodyFor;
    this.publisher = publisher;
    this.nameOf = nameOf;
    this.stallAfterMs = stallAfterMs;
    this.autoCancelMs = autoCancelMs;
    this.log = log;
    this.tasks = new Map();
    this.queues = new Map();
    this.seq = 0;
    this.stopped = false;
    this.heartbeat = setInterval(() => this.beat(), 2000);
    this.heartbeat.unref?.();
  }

  submit(companion, tool, args) {
    if (this.stopped) throw new Error('task runner is stopped');
    const id = `t-${++this.seq}`;
    let resolveDone;
    const done = new Promise((resolve) => { resolveDone = resolve; });
    const task = {
      id,
      companion,
      name: this.nameOf(companion),
      tool,
      args: args ?? {},
      state: TaskState.QUEUED,
      createdAt: Date.now(),
      startedAt: 0,
      updatedAt: Date.now(),
      result: null,
      error: null,
      cancelRequested: false,
      stallNotified: false,
      lastStateAt: Date.now(),
      abort: new AbortController(),
      done,
      resolveDone,
    };
    this.tasks.set(id, task);
    this.enqueue(companion, task);
    return task;
  }

  enqueue(companion, task) {
    let queue = this.queues.get(companion);
    if (!queue) {
      queue = { items: [], running: false };
      this.queues.set(companion, queue);
    }
    queue.items.push(task);
    if (!queue.running) void this.runQueue(companion, queue);
  }

  async runQueue(companion, queue) {
    queue.running = true;
    try {
      while (queue.items.length > 0 && !this.stopped) {
        const task = queue.items.shift();
        await this.runTask(task);
      }
    } finally {
      queue.running = false;
      if (queue.items.length === 0) this.queues.delete(companion);
    }
  }

  async runTask(task) {
    if (this.stopped || task.state !== TaskState.QUEUED) return;
    task.state = TaskState.RUNNING;
    task.startedAt = Date.now();
    task.updatedAt = task.startedAt;
    this.publish(task, 'started');
    let result = null;
    try {
      const body = this.bodyFor(task.companion);
      if (!body) throw new Error('buddy is not online');
      result = await body.invoke(task.tool, task.args, {
        signal: task.abort.signal,
        taskId: task.id,
        onProgress: (text) => {
          if (text == null || text === '') return;
          this.publisher.publish('buddy.task.progress', {
            task_id: task.id,
            companion: task.companion,
            name: task.name ?? '',
            tool: task.tool,
            elapsed_ms: Date.now() - (task.startedAt || task.createdAt),
            message: String(text),
            progress: true,
          });
        },
      });
      if (task.cancelRequested || task.abort.signal.aborted) {
        this.finish(task, TaskState.CANCELLED, null, 'cancelled by the external brain');
        return;
      }
      if (outcomeFailed(result)) {
        this.finish(task, TaskState.FAILED, result, modelText(result));
      } else {
        this.finish(task, TaskState.DONE, result, null);
      }
    } catch (bad) {
      const aborted = task.cancelRequested || task.abort.signal.aborted || bad?.name === 'AbortError';
      if (aborted) this.finish(task, TaskState.CANCELLED, null, 'cancelled by the external brain');
      else this.finish(task, TaskState.FAILED, result, bad?.message ?? String(bad));
    }
  }

  finish(task, state, result, error) {
    if (TERMINAL.has(task.state)) return;
    task.state = state;
    task.result = result;
    task.error = error;
    task.updatedAt = Date.now();
    this.publish(task, state);
    task.resolveDone?.();
  }

  status(id) {
    const task = this.tasks.get(id);
    if (!task) throw new Error(`unknown task: ${id}`);
    return this.json(task, task.state);
  }

  recent(companion, limit) {
    const n = Math.max(1, Math.min(200, Number(limit) || 20));
    const list = [...this.tasks.values()]
      .filter((t) => companion == null || t.companion === companion)
      .sort((a, b) => b.createdAt - a.createdAt);
    return list.slice(0, n).map((t) => this.json(t, t.state));
  }

  async waitFor(id, timeoutMs) {
    const task = this.tasks.get(id);
    if (!task) throw new Error(`unknown task: ${id}`);
    let timer;
    await Promise.race([
      task.done,
      new Promise((resolve) => {
        timer = setTimeout(resolve, Math.max(50, timeoutMs));
        timer.unref?.();
      }),
    ]);
    if (timer) clearTimeout(timer);
    return this.json(task, task.state);
  }

  cancel(id) {
    const task = this.tasks.get(id);
    if (!task) throw new Error(`unknown task: ${id}`);
    if (TERMINAL.has(task.state)) return this.json(task, task.state);
    task.cancelRequested = true;
    task.abort.abort();
    if (task.state === TaskState.QUEUED) {
      task.state = TaskState.CANCELLED;
      task.updatedAt = Date.now();
      task.resolveDone?.();
      this.publish(task, TaskState.CANCELLED);
      return this.json(task, TaskState.CANCELLED);
    }
    task.state = TaskState.CANCELLED;
    task.updatedAt = Date.now();
    task.resolveDone?.();
    this.publish(task, TaskState.CANCELLED);
    try {
      this.bodyFor(task.companion)?.cancel?.(task.id);
    } catch (bad) {
      this.log?.warn(`cancel ${task.id} failed: ${bad.message}`);
    }
    return this.json(task, TaskState.CANCELLED);
  }

  cancelRunning(companion) {
    for (const task of [...this.tasks.values()]) {
      if (task.companion === companion && !TERMINAL.has(task.state)) this.cancel(task.id);
    }
  }

  running() {
    let n = 0;
    for (const task of this.tasks.values()) {
      if (task.state === TaskState.RUNNING || task.state === TaskState.STALLED) n += 1;
    }
    return n;
  }

  runningFor(companion) {
    let n = 0;
    for (const task of this.tasks.values()) {
      if (task.companion === companion && (task.state === TaskState.RUNNING || task.state === TaskState.STALLED)) n += 1;
    }
    return n;
  }

  beat() {
    if (this.stopped) return;
    const now = Date.now();
    for (const task of this.tasks.values()) {
      if (task.state !== TaskState.RUNNING && task.state !== TaskState.STALLED) continue;
      const elapsed = now - (task.startedAt || task.createdAt);
      this.publisher.publish('buddy.task.progress', {
        task_id: task.id,
        companion: task.companion,
        name: task.name ?? '',
        tool: task.tool,
        elapsed_ms: elapsed,
        heartbeat: true,
      });
      if (this.stallAfterMs > 0 && elapsed > this.stallAfterMs && !task.stallNotified) {
        task.stallNotified = true;
        task.state = TaskState.STALLED;
        this.publish(task, TaskState.STALLED);
      }
      if (this.autoCancelMs > 0 && elapsed > this.autoCancelMs && !task.cancelRequested) {
        this.cancel(task.id);
        continue;
      }
      if (now - task.lastStateAt > 5000) {
        task.lastStateAt = now;
        const body = this.bodyFor(task.companion);
        Promise.resolve(body?.runtimeState?.()).then((text) => {
          if (text == null || text === '') return;
          this.publisher.publish('buddy.task.progress', {
            task_id: task.id,
            companion: task.companion,
            name: task.name ?? '',
            tool: task.tool,
            elapsed_ms: Date.now() - (task.startedAt || task.createdAt),
            state_text: truncate(String(text), 2048),
          });
        }).catch(() => {});
      }
    }
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    clearInterval(this.heartbeat);
    for (const task of [...this.tasks.values()]) {
      if (!TERMINAL.has(task.state)) {
        task.cancelRequested = true;
        task.abort.abort();
        this.finish(task, TaskState.CANCELLED, null, 'MSP node stopped');
      }
    }
  }

  publish(task, state) {
    const payload = this.json(task, state);
    this.publisher.publish(state === 'started' ? 'buddy.task' : 'buddy.task.result', payload);
  }

  json(task, state) {
    const out = {
      task_id: task.id,
      companion: task.companion,
      name: task.name ?? '',
      tool: task.tool,
      state,
      elapsed_ms: task.state === TaskState.RUNNING || task.state === TaskState.STALLED
        ? Date.now() - (task.startedAt || task.createdAt)
        : task.updatedAt - task.createdAt,
    };
    if (task.result != null) out.result = task.result;
    if (task.error != null) out.error = task.error;
    return out;
  }
}

export function outcomeFailed(result) {
  if (result == null) return false;
  if (typeof result === 'string') {
    const trimmed = result.trimStart();
    if (trimmed.startsWith('ERROR')) return true;
    if (!trimmed.startsWith('{')) return false;
    try {
      const parsed = JSON.parse(trimmed);
      return typeof parsed?.success === 'boolean' && !parsed.success;
    } catch {
      return false;
    }
  }
  if (typeof result === 'object' && !Array.isArray(result) && typeof result.success === 'boolean') {
    return !result.success;
  }
  return false;
}

export function modelText(result) {
  if (typeof result === 'string') {
    try {
      const parsed = JSON.parse(result);
      if (typeof parsed?.success === 'boolean' && typeof parsed.message === 'string') return parsed.message;
    } catch {
      // not an envelope
    }
    return result;
  }
  if (result != null && typeof result === 'object' && typeof result.success === 'boolean'
    && typeof result.message === 'string') {
    return result.message;
  }
  try {
    return JSON.stringify(result);
  } catch {
    return String(result);
  }
}

function truncate(text, max) {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}
