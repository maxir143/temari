export interface Waker {
  /** Resolves on wake() or after timeoutMs, whichever comes first. */
  wait(timeoutMs: number): Promise<void>;
  /** Releases every waiter currently sleeping, or latches for the next wait(). */
  wake(): void;
}

export function createWaker(): Waker {
  const waiters = new Set<() => void>();
  let pending = false;
  return {
    wait(timeoutMs) {
      if (pending) {
        pending = false;
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          waiters.delete(done);
          resolve();
        };
        const timer = setTimeout(done, timeoutMs);
        waiters.add(done);
      });
    },
    wake() {
      if (waiters.size === 0) {
        pending = true;
        return;
      }
      for (const done of [...waiters]) done();
    },
  };
}
