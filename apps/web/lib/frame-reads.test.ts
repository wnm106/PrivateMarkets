import test from 'node:test';
import assert from 'node:assert/strict';
import { createPageReadTracker, FRAME_READ_HEADER, withoutFrameMarker } from './frame-reads';

function fakeClock() {
  let now = 0;
  let timers: Array<{ at: number; fn: () => void; id: number }> = [];
  let next = 1;
  return {
    now: () => now,
    setTimeout: (fn: () => void, ms: number) => { const id = next++; timers.push({ at: now + ms, fn, id }); return id; },
    clearTimeout: (id: unknown) => { timers = timers.filter((t) => t.id !== id); },
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const due = timers[0];
        if (!due || due.at > end) break;
        timers.shift();
        now = due.at;
        due.fn();
      }
      now = end;
    },
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('a frame read waits for the page read in flight, then a quiet spell', async () => {
  const clock = fakeClock();
  const reads = createPageReadTracker(clock);
  reads.begin();
  let done = false;
  void reads.quiet({ quietMs: 150, maxWaitMs: 3000 }).then(() => { done = true; });
  clock.advance(800); await flush();
  assert.equal(done, false, 'page read still out');
  reads.end();
  clock.advance(100); await flush();
  assert.equal(done, false, 'not quiet long enough yet');
  clock.advance(60); await flush();
  assert.equal(done, true);
});

test('a page with no reads lets the frame go after one quiet spell', async () => {
  const clock = fakeClock();
  const reads = createPageReadTracker(clock);
  let done = false;
  void reads.quiet({ quietMs: 150, maxWaitMs: 3000 }).then(() => { done = true; });
  clock.advance(149); await flush();
  assert.equal(done, false);
  clock.advance(2); await flush();
  assert.equal(done, true);
});

test('a page that never goes quiet holds the frame back for maxWaitMs at most', async () => {
  const clock = fakeClock();
  const reads = createPageReadTracker(clock);
  reads.begin();
  let done = false;
  void reads.quiet({ quietMs: 150, maxWaitMs: 3000 }).then(() => { done = true; });
  clock.advance(2999); await flush();
  assert.equal(done, false);
  clock.advance(2); await flush();
  assert.equal(done, true);
});

test('the frame marker is taken off before the request leaves', () => {
  assert.equal(withoutFrameMarker({ headers: { authorization: 'x' } }), null);
  assert.equal(withoutFrameMarker(undefined), null);
  const stripped = withoutFrameMarker({ method: 'POST', headers: { authorization: 'x', [FRAME_READ_HEADER]: '1' } });
  assert.ok(stripped);
  const headers = new Headers(stripped!.headers as HeadersInit);
  assert.equal(headers.has(FRAME_READ_HEADER), false);
  assert.equal(headers.get('authorization'), 'x');
  assert.equal(stripped!.method, 'POST');
});
