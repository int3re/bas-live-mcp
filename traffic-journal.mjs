// Only sanitized, JSON-compatible events belong here. The serialized record also
// isolates the history from later mutations by a producer or a detail reader.
const encoder = new TextEncoder();
const PAGE_CHARS = 100000 - 512; // Reserve space for cursors, counts and flags.

function summary(event) {
  const { id, seq, phase, source, method, url, status, time, durationMs } = event;
  const { thread, pid, worker, clientIndex } = event;
  const part = phase === 'request' ? event.request : event.response;
  return { id, seq, phase, source, method, url, status, time, durationMs, kind:part?.kind ?? event.kind,
    thread, pid, worker, clientIndex, pageId:event.pageId, targetId:event.targetId,
    targetType:event.targetType,resourceType:event.resourceType,
    fromCache:event.fromCache,fromServiceWorker:event.fromServiceWorker };
}

function filterFor({source='all',phase='all',urlContains='',id,method,status,thread,pid,worker,clientIndex,pageId,targetId,resourceType}) {
  const verb = method?.toUpperCase();
  return row =>
    (source === 'all' || row.source === source) &&
    (phase === 'all' || phase === row.phase ||
      (phase === 'completed' && (row.phase === 'response' || row.phase === 'failed'))) &&
    (id === undefined || row.id === id) &&
    (status === undefined || row.status === status) &&
    (thread === undefined || row.thread === thread) &&
    (pid === undefined || row.pid === pid) &&
    (worker === undefined || row.worker === worker) &&
    (clientIndex === undefined || row.clientIndex === clientIndex) &&
    (!targetId || row.targetId===targetId) && (!pageId || row.pageId===pageId) &&
    (!resourceType || row.resourceType===resourceType) &&
    (!verb || row.method?.toUpperCase() === verb) &&
    (!urlContains || row.url?.includes(urlContains));
}

export class TrafficJournal {
  #capacity;
  #maxBytes;
  #bytes = 0;
  #last = 0;
  #closed = false;
  #entries = new Map();
  #pending = new Set();

  constructor({capacity=2000,maxBytes=16*1024*1024}={}) {
    if (![capacity,maxBytes].every(n => Number.isSafeInteger(n) && n > 0))
      throw new RangeError('capacity and maxBytes must be positive integers');
    this.#capacity = capacity;
    this.#maxBytes = maxBytes;
  }

  stats() {
    const count = this.#entries.size;
    const dropped = this.#last - count;
    return {firstSeq:count ? dropped+1 : 0, lastSeq:this.#last, dropped, count,
      bytes:this.#bytes, capacity:this.#capacity, maxBytes:this.#maxBytes, closed:this.#closed};
  }

  append(event) {
    if (this.#closed) return null;
    const seq = this.#last+1;
    const row = {...event,seq};
    let json = JSON.stringify(row);
    let bytes = encoder.encode(json).length;
    const meta = summary(row);
    // A single oversized preview must never block pagination forever.
    if (json.length > PAGE_CHARS || bytes > this.#maxBytes) {
      meta.truncated = true;
      json = JSON.stringify(meta);
      if (json.length > PAGE_CHARS) throw new RangeError('Oversized traffic metadata');
      bytes = encoder.encode(json).length;
    }
    this.#last = seq;
    this.#entries.set(seq,{meta,json,bytes});
    this.#bytes += bytes;
    while (this.#entries.size > this.#capacity || this.#bytes > this.#maxBytes) {
      const first = seq - this.#entries.size + 1;
      this.#bytes -= this.#entries.get(first).bytes;
      this.#entries.delete(first);
    }
    for (const waiter of this.#pending) {
      if (waiter.matches(meta)) waiter.wake();
    }
    return JSON.parse(json);
  }

  close() {
    this.#closed = true;
    for (const waiter of this.#pending) waiter.wake();
  }

  #wait(matches, ms, signal) {
    return new Promise((resolve,reject) => {
      const finish = () => {
        clearTimeout(timer);
        this.#pending.delete(waiter);
        signal?.removeEventListener('abort',cancel);
      };
      const cancel = () => { finish(); reject(signal.reason); };
      const waiter = {matches,wake:() => { finish(); resolve(); }};
      const timer = setTimeout(waiter.wake,ms);
      this.#pending.add(waiter);
      signal?.addEventListener('abort',cancel,{once:true});
    });
  }

  async read(options={},signal) {
    const {after=0,limit=20,waitMs=0,detail=false} = options;
    if (![after,waitMs,limit].every(n => Number.isSafeInteger(n) && n >= 0) || !limit || waitMs > 2147483647)
      throw new RangeError('Invalid traffic cursor, limit or timeout');
    const matches = filterFor(options);
    const deadline = Date.now()+waitMs;
    let nextCursor = after, missed = 0;
    while (true) {
      signal?.throwIfAborted();
      const {dropped,lastSeq,firstSeq,closed} = this.stats();
      if (nextCursor < dropped) {
        missed += dropped-nextCursor;
        nextCursor = dropped;
      }
      const events = [];
      let chars = 0, hasMore = false;
      // Advance over irrelevant rows too, but never consume a matching row
      // which did not fit this page. Readers own their cursors independently.
      while (nextCursor < lastSeq) {
        const {meta,json} = this.#entries.get(nextCursor+1);
        if (matches(meta)) {
          const value = detail ? json : JSON.stringify(meta);
          if (events.length === limit || (events.length && chars+value.length > PAGE_CHARS)) {
            hasMore = true;
            break;
          }
          events.push(JSON.parse(value));
          chars += value.length+1;
        }
        nextCursor++;
      }
      const left = deadline-Date.now();
      if (events.length || closed || left <= 0) {
        return {events,nextCursor,hasMore,missed,firstSeq,lastSeq,closed,
          timedOut:waitMs > 0 && !events.length && !closed};
      }
      await this.#wait(row => row.seq > nextCursor && matches(row),left,signal);
    }
  }
}
