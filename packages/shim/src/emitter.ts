// `window.mpurse.updateEmitter` の最小のスタブ（03 章 5、Q1）。
// `removeAllListeners().on(...)` のようなメソッドチェーンで TypeError になり、サイト全体が止まるのを防ぐ。
// 各メソッドは `this` を返す。承認で `addressChanged`・`stateChanged(true)` を発火する。

type Listener = (...args: unknown[]) => void;

export class UpdateEmitter {
  private readonly listeners = new Map<string, { fn: Listener; once: boolean }[]>();

  on(event: string, fn: Listener): this {
    return this.add(event, fn, false);
  }
  addListener(event: string, fn: Listener): this {
    return this.add(event, fn, false);
  }
  once(event: string, fn: Listener): this {
    return this.add(event, fn, true);
  }
  off(event: string, fn: Listener): this {
    return this.removeListener(event, fn);
  }
  removeListener(event: string, fn: Listener): this {
    const list = this.listeners.get(event);
    if (list) this.listeners.set(event, list.filter((l) => l.fn !== fn));
    return this;
  }
  removeAllListeners(event?: string): this {
    if (event === undefined) this.listeners.clear();
    else this.listeners.delete(event);
    return this;
  }
  emit(event: string, ...args: unknown[]): boolean {
    const list = [...(this.listeners.get(event) ?? [])];
    for (const l of list) {
      if (l.once) this.removeListener(event, l.fn);
      try {
        l.fn(...args);
      } catch {
        // サイトのリスナーの例外で、他のリスナーを止めない
      }
    }
    return list.length > 0;
  }

  private add(event: string, fn: Listener, once: boolean): this {
    if (typeof fn !== 'function') return this;
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), { fn, once }]);
    return this;
  }
}
