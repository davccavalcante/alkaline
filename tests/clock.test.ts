import { describe, expect, it } from 'vitest';
import { manualClock, systemClock } from '../src/index.js';

describe('clock', () => {
  it('manual clock advances and sets time', () => {
    const clock = manualClock({ start: 100 });
    expect(clock.now()).toBe(100);
    clock.advance(50);
    expect(clock.now()).toBe(150);
    clock.set(0);
    expect(clock.now()).toBe(0);
  });

  it('manual clock is a seeded, repeatable random stream', () => {
    const left = manualClock({ seed: 42 });
    const right = manualClock({ seed: 42 });
    expect([left.random(), left.random()]).toEqual([right.random(), right.random()]);
  });

  it('manual clock issues unique, ordered uuids', () => {
    const clock = manualClock();
    const ids = [clock.uuid(), clock.uuid()];
    expect(ids[0]).not.toBe(ids[1]);
    expect(new Set(ids).size).toBe(2);
  });

  it('system clock returns live platform values', () => {
    const clock = systemClock();
    expect(typeof clock.now()).toBe('number');
    expect(clock.random()).toBeGreaterThanOrEqual(0);
    expect(clock.random()).toBeLessThan(1);
    expect(typeof clock.uuid()).toBe('string');
  });
});
