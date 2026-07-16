import { describe, expect, it } from 'vitest';
import { ManualClock } from '../../src/main/fake/clock';

describe('ManualClock', () => {
  it('runs equal-deadline callbacks in insertion order without sleeping', () => {
    const clock = new ManualClock();
    const order: string[] = [];
    clock.setTimer(20, () => order.push('later'));
    clock.setTimer(10, () => order.push('first'));
    clock.setTimer(10, () => order.push('second'));

    clock.advanceBy(10);
    expect(order).toEqual(['first', 'second']);
    clock.runAll();
    expect(order).toEqual(['first', 'second', 'later']);
  });

  it('does not run cancelled callbacks', () => {
    const clock = new ManualClock();
    let called = false;
    const cancel = clock.setTimer(10, () => {
      called = true;
    });
    cancel();
    clock.runAll();
    expect(called).toBe(false);
  });
});
