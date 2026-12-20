import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWaker } from './wake.ts';

describe('wake', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('wake releases every current waiter before its timeout', async () => {
    const waker = createWaker();
    let released = 0;
    const waits = [
      waker.wait(1000).then(() => { released++; }),
      waker.wait(1000).then(() => { released++; }),
    ];
    await vi.advanceTimersByTimeAsync(0);
    expect(released).toBe(0);

    waker.wake();
    await Promise.all(waits);
    expect(released).toBe(2);
  });

  it('timeout releases a waiter with no wake call', async () => {
    const waker = createWaker();
    let released = false;
    const wait = waker.wait(1000).then(() => { released = true; });

    await vi.advanceTimersByTimeAsync(999);
    expect(released).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await wait;
    expect(released).toBe(true);
  });

  it('wake with no waiter is latched and consumed by the next wait', async () => {
    const waker = createWaker();
    waker.wake();

    let released = false;
    await waker.wait(1000).then(() => { released = true; });
    expect(released).toBe(true);

    // The latch is single-use: the following wait sleeps until its timeout.
    let next = false;
    const wait = waker.wait(1000).then(() => { next = true; });
    await vi.advanceTimersByTimeAsync(999);
    expect(next).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await wait;
    expect(next).toBe(true);
  });

  it('wake before wait resolves the next wait at once', async () => {
    const waker = createWaker();
    waker.wake();

    let released = false;
    const wait = waker.wait(1000).then(() => { released = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(released).toBe(true);
    await wait;
  });
});
