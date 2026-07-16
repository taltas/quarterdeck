import type { Clock } from '../../shared/adapters';
import { BASE_TIME } from '../../fixtures/scenarios';

export class ScenarioClock implements Clock {
  private logicalMs = Date.parse(BASE_TIME);

  now(): Date {
    return new Date(this.logicalMs);
  }

  setTimer(delayMs: number, callback: () => void): () => void {
    const timer = setTimeout(() => {
      this.logicalMs += delayMs;
      callback();
    }, delayMs);
    return () => clearTimeout(timer);
  }
}

type ScheduledTimer = {
  id: number;
  due: number;
  order: number;
  callback: () => void;
  cancelled: boolean;
};

export class ManualClock implements Clock {
  private elapsedMs = 0;
  private nextId = 1;
  private nextOrder = 1;
  private readonly timers: ScheduledTimer[] = [];

  now(): Date {
    return new Date(Date.parse(BASE_TIME) + this.elapsedMs);
  }

  setTimer(delayMs: number, callback: () => void): () => void {
    const timer: ScheduledTimer = {
      id: this.nextId++,
      due: this.elapsedMs + delayMs,
      order: this.nextOrder++,
      callback,
      cancelled: false,
    };
    this.timers.push(timer);
    return () => {
      timer.cancelled = true;
    };
  }

  advanceBy(ms: number): void {
    const target = this.elapsedMs + ms;
    while (true) {
      const next = this.timers
        .filter((timer) => !timer.cancelled && timer.due <= target)
        .sort((a, b) => a.due - b.due || a.order - b.order)[0];
      if (!next) break;
      next.cancelled = true;
      this.elapsedMs = next.due;
      next.callback();
    }
    this.elapsedMs = target;
  }

  runAll(): void {
    while (true) {
      const next = this.timers
        .filter((timer) => !timer.cancelled)
        .sort((a, b) => a.due - b.due || a.order - b.order)[0];
      if (!next) return;
      this.advanceBy(next.due - this.elapsedMs);
    }
  }
}
