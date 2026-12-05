/** Bound insert parameter counts on large imports without changing their order. */
export function chunks<T>(items: readonly T[], size: number): T[][] {
  if (size <= 0) throw new Error('chunk size must be positive');
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    result.push([...items.slice(index, index + size)] as T[]);
  }
  return result;
}
