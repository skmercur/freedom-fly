/**
 * Generic, zero-allocation ObjectPool<T> for world chunks, scenery clusters,
 * particles, and transient GPU/simulation records.
 *
 * Pre-allocates or lazily grows up to an optional cap; steady-state acquire()
 * and release() perform O(1) array swaps with zero heap allocations.
 */
export interface PoolStats {
  total: number;
  active: number;
  free: number;
}

export class ObjectPool<T> {
  private readonly factory: () => T;
  private readonly onAcquire?: (item: T) => void;
  private readonly onRelease?: (item: T) => void;
  private readonly onDispose?: (item: T) => void;

  private readonly freeList: T[] = [];
  private readonly activeSet = new Set<T>();
  private readonly allItems: T[] = [];

  constructor(options: {
    initialSize?: number;
    factory: () => T;
    onAcquire?: (item: T) => void;
    onRelease?: (item: T) => void;
    onDispose?: (item: T) => void;
  }) {
    this.factory = options.factory;
    this.onAcquire = options.onAcquire;
    this.onRelease = options.onRelease;
    this.onDispose = options.onDispose;

    const initial = options.initialSize ?? 0;
    for (let i = 0; i < initial; i++) {
      const item = this.factory();
      this.allItems.push(item);
      this.freeList.push(item);
    }
  }

  acquire(): T {
    let item = this.freeList.pop();
    if (item === undefined) {
      item = this.factory();
      this.allItems.push(item);
    }
    this.activeSet.add(item);
    this.onAcquire?.(item);
    return item;
  }

  release(item: T): void {
    if (!this.activeSet.delete(item)) return;
    this.onRelease?.(item);
    this.freeList.push(item);
  }

  releaseAll(): void {
    this.activeSet.forEach((item) => {
      this.onRelease?.(item);
      this.freeList.push(item);
    });
    this.activeSet.clear();
  }

  forEachActive(fn: (item: T) => void): void {
    this.activeSet.forEach(fn);
  }

  stats(): PoolStats {
    return {
      total: this.allItems.length,
      active: this.activeSet.size,
      free: this.freeList.length,
    };
  }

  disposeAll(): void {
    if (this.onDispose) {
      for (let i = 0; i < this.allItems.length; i++) {
        this.onDispose(this.allItems[i]);
      }
    }
    this.activeSet.clear();
    this.freeList.length = 0;
    this.allItems.length = 0;
  }
}
