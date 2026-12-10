/**
 * Minimal FIFO counting semaphore used to enforce per-provider concurrency
 * (instructions §2: "Concurrency"; ADR-0008 limits concurrent jobs so the
 * provider load stays bounded).
 */

export class Semaphore {
  readonly #permits: number;
  #active = 0;
  readonly #waiting: Array<() => void> = [];

  constructor(permits: number) {
    if (!Number.isInteger(permits) || permits < 1) {
      throw new Error(`Semaphore requires a positive integer number of permits, got ${permits}`);
    }
    this.#permits = permits;
  }

  get active(): number {
    return this.#active;
  }

  get available(): number {
    return this.#permits - this.#active;
  }

  get pending(): number {
    return this.#waiting.length;
  }

  /**
   * Acquires a permit, waiting FIFO when exhausted. Returns the release
   * function; always call it (typically in a finally block).
   */
  async acquire(): Promise<() => void> {
    if (this.#active < this.#permits) {
      this.#active += 1;
      return this.#makeReleaser();
    }
    await new Promise<void>((resolve) => {
      this.#waiting.push(resolve);
    });
    this.#active += 1;
    return this.#makeReleaser();
  }

  #makeReleaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#active -= 1;
      const next = this.#waiting.shift();
      if (next !== undefined) next(); // hand the permit directly to the next waiter
    };
  }

  /** Runs `task` while holding a permit. */
  async run<T>(task: () => Promise<T>): Promise<T> {
    const release = await this.acquire();
    try {
      return await task();
    } finally {
      release();
    }
  }
}