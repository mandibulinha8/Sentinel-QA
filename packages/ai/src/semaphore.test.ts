import { describe, expect, it } from "vitest";
import { Semaphore } from "./semaphore.js";

describe("Semaphore", () => {
  it("rejects invalid permit counts", () => {
    expect(() => new Semaphore(0)).toThrow();
    expect(() => new Semaphore(1.5)).toThrow();
  });

  it("limits concurrent holders", async () => {
    const semaphore = new Semaphore(2);
    let current = 0;
    let max = 0;
    const task = async (): Promise<void> => {
      await semaphore.run(async () => {
        current += 1;
        max = Math.max(max, current);
        await new Promise((resolve) => setTimeout(resolve, 10));
        current -= 1;
      });
    };
    await Promise.all([task(), task(), task(), task(), task()]);
    expect(max).toBe(2);
    expect(semaphore.active).toBe(0);
    expect(semaphore.available).toBe(2);
  });

  it("wakes waiters in FIFO order", async () => {
    const semaphore = new Semaphore(1);
    const order: number[] = [];
    const makeTask = (id: number): Promise<void> =>
      semaphore.run(async () => {
        order.push(id);
        await new Promise((resolve) => setTimeout(resolve, 5));
      });
    const first = makeTask(1);
    const second = makeTask(2);
    const third = makeTask(3);
    await Promise.all([first, second, third]);
    expect(order).toEqual([1, 2, 3]);
  });

  it("release is idempotent", async () => {
    const semaphore = new Semaphore(1);
    const release = await semaphore.acquire();
    release();
    release();
    expect(semaphore.active).toBe(0);
  });
});