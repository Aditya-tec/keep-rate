/** Runs at most `max` of the given tasks at a time, in the order they were submitted. */
export function limiter(max: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active < max) active++;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await task();
    } finally {
      // Hand the slot straight to the next task, so the count never exceeds `max`.
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}
