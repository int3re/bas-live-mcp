import test from 'node:test';
import assert from 'node:assert/strict';
import { TrafficJournal } from '../traffic-journal.mjs';

function event(changes={}) {
  return {id:'batch-1',source:'browser',phase:'response',method:'GET',status:200,
    time:1234,durationMs:25,url:'https://example.test/items',
    request:{kind:'empty'},response:{kind:'json',preview:'{"ok":true}'},...changes};
}

test('readers have independent cursors and cannot mutate journal contents',async()=>{
  const j = new TrafficJournal();
  const original = event();
  const saved = j.append(original);
  assert.equal(saved.seq,1);
  saved.response.preview = 'changed';
  original.response.preview = 'changed';
  j.append(event());
  const one = await j.read({limit:1});
  assert.ok(one.hasMore);
  assert.equal(one.nextCursor,1);
  assert.deepEqual(one.events[0],{id:'batch-1',source:'browser',phase:'response',
    method:'GET',status:200,time:1234,durationMs:25,url:'https://example.test/items',kind:'json',seq:1});
  const two = await j.read({after:one.nextCursor});
  assert.equal(two.events[0].seq,2);
  assert.equal(two.hasMore,false);
  const all = await j.read({detail:true});
  assert.equal(all.events.length,2);
  assert.deepEqual(all.events[0],{...event(),seq:1});
  all.events[0].response.kind = 'mutated';
  assert.equal((await j.read({detail:true})).events[0].response.kind,'json');
});

test('filters preserve status zero, request body kind, failed and successful completions',async()=>{
  const j = new TrafficJournal();
  j.append(event({phase:'request',status:0,request:{kind:'form'}}));
  j.append(event({phase:'failed',status:0}));
  j.append(event({id:'c',source:'client',url:'https://example.test/publish',method:'POST',status:429}));
  j.append(event({id:'b'}));
  assert.equal((await j.read({phase:'request'})).events[0].kind,'form');
  assert.deepEqual((await j.read({status:0})).events.map(e=>e.seq),[1,2]);
  assert.deepEqual((await j.read({phase:'failed'})).events.map(e=>e.seq),[2]);
  const filters = {id:'c',source:'client',phase:'completed',urlContains:'/publish',method:'post',status:429};
  assert.deepEqual((await j.read(filters)).events.map(e=>e.seq),[3]);
  const page = await j.read({phase:'completed',source:'browser',limit:1});
  assert.equal(page.nextCursor,3);
  assert.equal(page.hasMore,true);
  assert.deepEqual(page.events.map(e=>e.seq),[2]);
  const empty = await j.read({urlContains:'/not-here'});
  assert.deepEqual(empty.events,[]);
  assert.equal(empty.nextCursor,4);
});

test('host, thread zero, attempt and client filters paginate interleaved requests',async()=>{
  const j = new TrafficJournal();
  const a = {source:'client',thread:0,pid:900,worker:'attempt-a',clientIndex:1};
  const b = {...a,thread:1,worker:'attempt-b'};
  j.append(event({...a,phase:'request'}));
  j.append(event({...b,phase:'request'}));
  j.append(event({...a,clientIndex:2}));
  j.append(event(b));
  j.append(event(a));
  j.append(event({...a,worker:'attempt-c'}));
  j.append(event({...a,pid:901,worker:'attempt-d'}));
  j.append(event());
  const page = await j.read({...a,limit:1});
  assert.equal(page.hasMore,true);
  assert.equal(page.nextCursor,4);
  assert.equal(page.events.length,1);
  for (const [k,v] of Object.entries(a)) assert.equal(page.events[0][k],v);
  const next = await j.read({...a,after:page.nextCursor,detail:true});
  assert.deepEqual(next.events.map(e=>e.seq),[5]);
  assert.equal(next.nextCursor,8);
  assert.equal(next.hasMore,false);
  assert.deepEqual((await j.read({thread:0})).events.map(e=>e.seq),[1,3,5,6,7]);
  assert.deepEqual((await j.read({pid:900,thread:0,phase:'completed'})).events.map(e=>e.seq),[3,5,6]);
  assert.deepEqual((await j.read({worker:'attempt-c'})).events.map(e=>e.seq),[6]);
  assert.deepEqual((await j.read({clientIndex:2})).events.map(e=>e.seq),[3]);
  assert.equal((await j.read()).events.length,8);
});

test('concurrent subscribers distinguish attempts sharing a BAS thread number',async()=>{
  const j = new TrafficJournal();
  const a = {thread:0,pid:31,worker:'first',clientIndex:1};
  const b = {...a,thread:1,worker:'parallel'};
  const next = {...a,worker:'retry'};
  const readers = [a,b,a,next].map(filter => j.read({...filter,waitMs:1000}));
  j.append(event({...a,pid:32}));
  j.append(event({...a,clientIndex:2}));
  j.append(event(b));
  assert.deepEqual((await readers[1]).events.map(e=>e.seq),[3]);
  j.append(event(a));
  for (const page of await Promise.all([readers[0],readers[2]])) {
    assert.deepEqual(page.events.map(e=>e.seq),[4]);
    assert.equal(page.timedOut,false);
  }
  j.append(event(next));
  assert.deepEqual((await readers[3]).events.map(e=>e.seq),[5]);
});

test('count and UTF-8 byte eviction report gaps only for affected cursors',async()=>{
  const j = new TrafficJournal({capacity:3});
  for(let n=0;n<10;n++) j.append(event());
  assert.equal(j.stats().count,3);
  assert.equal(j.stats().firstSeq,8);
  assert.equal(j.stats().lastSeq,10);
  assert.equal(j.stats().dropped,7);
  assert.equal((await j.read({after:4})).missed,3);
  assert.equal((await j.read({after:7})).missed,0);
  assert.deepEqual((await j.read()).events.map(e=>e.seq),[8,9,10]);
  const item = event({id:'запрос',response:{kind:'text',preview:'Привет'.repeat(100)}});
  const bytes = new TextEncoder().encode(JSON.stringify({...item,seq:1})).length;
  const tiny = new TrafficJournal({maxBytes:bytes*2-1});
  tiny.append(item); tiny.append(item);
  assert.equal(tiny.stats().bytes,bytes);
  assert.equal(tiny.stats().count,1);
  assert.equal((await tiny.read()).missed,1);
});

test('bounded detail pages never lose an event on the size boundary',async()=>{
  const j = new TrafficJournal();
  for(const size of [60000,60000,125000,1000])
    j.append(event({response:{kind:'text',preview:'x'.repeat(size)}}));
  let after = 0;
  const events = [];
  for(let i=0;i<4;i++) {
    const page = await j.read({after,detail:true});
    assert.ok(JSON.stringify(page).length<=100000);
    assert.ok(page.nextCursor>after);
    events.push(...page.events);
    after = page.nextCursor;
    if (!page.hasMore) break;
  }
  assert.deepEqual(events.map(x=>x.seq),[1,2,3,4]);
  assert.equal(events[2].truncated,true);
  assert.equal(events[1].response.preview.length,60000);
});

test('concurrent long polls wake on matching events, close preserves history',async()=>{
  const j = new TrafficJournal();
  const a = j.read({source:'client',waitMs:1500});
  const b = j.read({source:'browser',waitMs:1500});
  const c = j.read({source:'client',waitMs:1500});
  j.append(event({source:'client'}));
  for(const page of await Promise.all([a,c])) {
    assert.equal(page.timedOut,false);
    assert.equal(page.events[0].seq,1);
    assert.equal(page.closed,false);
  }
  j.close();
  j.close();
  const page = await b;
  assert.equal(page.closed,true);
  assert.equal(page.timedOut,false);
  assert.deepEqual(page.events,[]);
  assert.equal(page.nextCursor,1);
  assert.equal(j.append(event()),null);
  assert.deepEqual((await j.read()).events.map(e=>e.seq),[1]);
});

test('timeout, abort and invalid input do not consume history',async()=>{
  const j = new TrafficJournal();
  const blocked = j.read({id:'other',waitMs:10});
  j.append(event());
  const result = await blocked;
  assert.equal(result.timedOut,true);
  assert.equal(result.nextCursor,1);
  const controller = new AbortController();
  const wait = j.read({after:1,waitMs:1000},controller.signal);
  controller.abort();
  await assert.rejects(wait,{name:'AbortError'});
  await assert.rejects(j.read({},controller.signal),{name:'AbortError'});
  await assert.rejects(j.read({after:-1}),RangeError);
  await assert.rejects(j.read({limit:0}),RangeError);
  assert.throws(()=>new TrafficJournal({capacity:0}),RangeError);
  j.append(event());
  assert.equal((await j.read()).events.length,2);
});
