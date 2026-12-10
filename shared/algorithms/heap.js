// A binary min-heap: push and pop in O(log n), peek in O(1).
// The shown JavaScript for Dijkstra and Prim imports it with one line, like the Python code imports heapq.

export class MinHeap {
  /** compare(a, b) < 0 when a should come out first. */
  constructor(compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0)) {
    this.compare = compare
    this.items = []
  }
  get size() {
    return this.items.length
  }
  peek() {
    return this.items[0]
  }
  push(item) {
    const a = this.items
    a.push(item)
    let i = a.length - 1
    while (i > 0) {
      const p = (i - 1) >> 1
      if (this.compare(a[i], a[p]) >= 0) break
      ;[a[i], a[p]] = [a[p], a[i]]
      i = p
    }
  }
  pop() {
    const a = this.items
    if (!a.length) return undefined
    const top = a[0]
    const last = a.pop()
    if (a.length) {
      a[0] = last
      let i = 0
      for (;;) {
        const l = 2 * i + 1
        const r = l + 1
        let m = i
        if (l < a.length && this.compare(a[l], a[m]) < 0) m = l
        if (r < a.length && this.compare(a[r], a[m]) < 0) m = r
        if (m === i) break
        ;[a[i], a[m]] = [a[m], a[i]]
        i = m
      }
    }
    return top
  }
  /** All items in no particular order (for display). */
  toArray() {
    return [...this.items]
  }
}
