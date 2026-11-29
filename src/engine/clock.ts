/**
 * Time source for the engine. All game logic awaits `clock.sleep(ms)`, so the
 * same async code runs in real time on the server and in simulated time in tests.
 */
export interface Clock {
  /** Current game time in milliseconds. */
  now(): number;
  /** Resolve after `ms` milliseconds of game time. */
  sleep(ms: number): Promise<void>;
}

/** Wall-clock time measured from construction. */
export class RealClock implements Clock {
  private readonly origin = Date.now();
  now(): number {
    return Date.now() - this.origin;
  }
  sleep(ms: number): Promise<void> {
    // setTimeout truncates fractional delays, which can wake a scheduled observation early.
    return new Promise((resolve) => setTimeout(resolve, Math.max(0, Math.ceil(ms))));
  }
}

/** Waits until every pending promise callback has run. */
const flushMicrotasks = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Deterministic clock for tests: time only moves when `advance` is called, and
 * timers fire in chronological order (ties in creation order).
 */
export class VirtualClock implements Clock {
  private time = 0;
  private seq = 0;
  private timers: Array<{ at: number; seq: number; resolve: () => void }> = [];

  now(): number {
    return this.time;
  }

  sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      this.timers.push({ at: this.time + Math.max(0, ms), seq: this.seq++, resolve });
    });
  }

  /** Move time forward by `ms`, firing every timer that falls due on the way. */
  async advance(ms: number): Promise<void> {
    const end = this.time + ms;
    await flushMicrotasks();
    for (;;) {
      this.timers.sort((a, b) => a.at - b.at || a.seq - b.seq);
      const next = this.timers[0];
      if (!next || next.at > end) break;
      this.timers.shift();
      this.time = next.at;
      next.resolve();
      await flushMicrotasks();
    }
    this.time = end;
    await flushMicrotasks();
  }

  /** Advance in seconds — convenient in tests because speeds are in squares/second. */
  advanceSeconds(s: number): Promise<void> {
    return this.advance(s * 1000);
  }
}
