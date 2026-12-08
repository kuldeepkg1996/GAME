/**
 * Zero-allocation object pool.
 *
 * Every pooled item is created once up-front. Acquire/release only flip flags and move integers on
 * a pre-sized free-list, so spawning bullets, muzzle flashes, debris and explosions mid-combat never
 * allocates and never triggers a GC pause. When the pool is exhausted, the oldest live item is
 * recycled (round-robin) so effects always appear instead of silently dropping.
 *
 * All functions are worklets: they run on the Filament render thread inside the simulation.
 */

export interface Poolable {
  slot: number;
  active: boolean;
}

export interface Pool<T extends Poolable> {
  items: T[];
  /** Stack of free slot indices; only the first `freeCount` entries are valid. */
  free: number[];
  freeCount: number;
  capacity: number;
  /** Round-robin cursor used to steal the oldest item when the pool is full. */
  stealCursor: number;
  /** Number of currently active items. */
  activeCount: number;
}

export function createPool<T extends Poolable>(capacity: number, factory: (slot: number) => T): Pool<T> {
  'worklet';
  const items: T[] = [];
  const free: number[] = [];
  for (let i = 0; i < capacity; i++) {
    items.push(factory(i));
    free.push(capacity - 1 - i);
  }
  return { items, free, freeCount: capacity, capacity, stealCursor: 0, activeCount: 0 };
}

/** Returns a free (or recycled) item, already marked active. Never allocates. */
export function poolAcquire<T extends Poolable>(pool: Pool<T>): T {
  'worklet';
  if (pool.freeCount > 0) {
    pool.freeCount--;
    const item = pool.items[pool.free[pool.freeCount]];
    item.active = true;
    pool.activeCount++;
    return item;
  }
  // Exhausted: recycle in round-robin order (approximates "oldest").
  const item = pool.items[pool.stealCursor];
  pool.stealCursor = (pool.stealCursor + 1) % pool.capacity;
  item.active = true;
  return item;
}

export function poolRelease<T extends Poolable>(pool: Pool<T>, item: T): void {
  'worklet';
  if (!item.active) return;
  item.active = false;
  pool.free[pool.freeCount] = item.slot;
  pool.freeCount++;
  pool.activeCount--;
}

export function poolReleaseAll<T extends Poolable>(pool: Pool<T>): void {
  'worklet';
  pool.freeCount = 0;
  for (let i = pool.capacity - 1; i >= 0; i--) {
    pool.items[i].active = false;
    pool.free[pool.freeCount++] = i;
  }
  pool.activeCount = 0;
}
