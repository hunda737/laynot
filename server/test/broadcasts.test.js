import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBackend } from '../src/backend.js';
import { broadcastText, runBroadcast } from '../src/broadcasts.js';
import { Telegram } from '../src/telegram.js';
import { makeBot, NOW, person, TOKEN } from './helpers.js';

const job = (over = {}) => ({ id: 5, title: 'Big <news>', body: 'Play & win', hasImage: false, buttons: [], audience: 'all', testTelegramId: null, ...over });

function make() {
  const ctx = makeBot();
  for (const id of [1, 2, 3]) ctx.db.upsertChatUser(person(id, id === 3 ? { language_code: 'am' } : {}), NOW, 180);
  const reports = [];
  const backend = {
    image: new Blob(['png'], { type: 'image/png' }),
    cancelAt: Infinity,
    async broadcastImage() { return this.image; },
    async reportBroadcast(id, p) { reports.push(p); return { cancelled: reports.length >= this.cancelAt }; },
  };
  return { ...ctx, backend, reports, run: (j, extra) => runBroadcast(j, { ...ctx, backend, ...extra }) };
}
const chats = (tg, method) => tg.of(method).map((c) => c.params.chat_id);

test('the text is escaped, with the title in bold', () => {
  assert.equal(broadcastText(job()), '<b>Big &lt;news&gt;</b>\n\nPlay &amp; win');
  assert.equal(broadcastText({ title: '', body: 'x' }), 'x');
});

test('everyone gets it once, with the buttons, and the counts are reported', async () => {
  const { run, tg, reports } = make();
  await run(job({ buttons: [{ text: 'Play', kind: 'play' }, { text: 'Site', kind: 'link', url: 'https://x.example' }] }));
  assert.deepEqual(chats(tg, 'sendMessage'), [1, 2, 3]);
  assert.deepEqual(tg.last('sendMessage').reply_markup.inline_keyboard, [
    [{ text: 'Play', web_app: { url: 'https://laynot.example' } }],
    [{ text: 'Site', url: 'https://x.example' }],
  ]);
  assert.deepEqual(reports.at(-1), { total: 3, sent: 3, blocked: 0, failed: 0, done: true });
});

test('a language or a test reaches only those people', async () => {
  const { run, tg } = make();
  await run(job({ audience: 'am' }));
  assert.deepEqual(chats(tg, 'sendMessage'), [3]);
  await run(job({ id: 6, testTelegramId: 2 }));
  assert.deepEqual(chats(tg, 'sendMessage'), [3, 2]);
});

test('a picture is uploaded once and then reused', async () => {
  const { run, tg, backend } = make();
  const call = tg.call.bind(tg);
  tg.call = async (method, params) => (await call(method, params), method === 'sendPhoto' ? { photo: [{ file_id: 'small' }, { file_id: 'big' }] } : true);
  await run(job({ hasImage: true }));
  assert.deepEqual(tg.of('sendPhoto').map((c) => (c.params.photo === backend.image ? 'upload' : c.params.photo)), ['upload', 'big', 'big']);
  assert.match(tg.last('sendPhoto').caption, /Play &amp; win/);
});

test('without its picture nothing is sent and the job stays open', async () => {
  const { run, tg, backend, reports } = make();
  backend.image = null;
  await run(job({ hasImage: true }));
  assert.equal(tg.calls.length + reports.length, 0);
});

test('after a restart it continues and nobody gets it twice', async () => {
  const { run, tg, db, reports } = make();
  db.setPortalSend(5, 1, 'sent');
  db.setPortalSend(5, 2, 'sending'); // stopped in the middle of this one
  await run(job());
  assert.deepEqual(chats(tg, 'sendMessage'), [3]);
  assert.deepEqual(reports.at(-1), { total: 3, sent: 2, blocked: 0, failed: 1, done: true });
  await run(job()); // the last report was lost
  assert.equal(tg.of('sendMessage').length, 1);
  assert.deepEqual(reports.at(-1), { total: 3, sent: 2, blocked: 0, failed: 1, done: true });
});

test('blocked and failed players are counted and do not stop the rest', async () => {
  const { run, tg, db, reports } = make();
  tg.fail('sendMessage', { code: 403, description: 'Forbidden: bot was blocked by the user', chatId: 1 });
  tg.fail('sendMessage', { code: 400, chatId: 2 });
  const errors = console.error;
  console.error = () => {};
  try {
    await run(job());
  } finally {
    console.error = errors;
  }
  assert.deepEqual(reports.at(-1), { total: 3, sent: 1, blocked: 1, failed: 1, done: true });
  assert.equal(db.getUser(1).status, 'blocked');
});

test('cancelling or shutting down stops it', async () => {
  const { run, tg, backend, reports } = make();
  backend.cancelAt = 1;
  await run(job());
  await run(job({ id: 6 }), { stopped: () => true });
  assert.equal(tg.of('sendMessage').length, 0);
  assert.ok(reports.every((r) => !r.done));
});

test('audienceCounts leaves out blocked players', () => {
  const { db } = make();
  db.setStatus(1, 'blocked');
  assert.deepEqual(db.audienceCounts(), { all: 2, en: 1, am: 1 });
});

test('the API client: work, picture and reports; null when it is down', async () => {
  const seen = [];
  const answers = { next: () => Response.json({ job: { id: 5 } }), image: () => new Response('png', { headers: { 'Content-Type': 'image/png' } }), progress: () => Response.json({ cancelled: true }) };
  const make = (fetchImpl) => createBackend({ url: 'http://api.test', secret: 'x'.repeat(40), fetchImpl });
  const api = make(async (url, init) => (seen.push(`${init.method} ${url}`), answers[url.split('/').at(-1)]()));
  assert.deepEqual(await api.nextBroadcast({ all: 1, en: 1, am: 0 }), { id: 5 });
  assert.equal((await api.broadcastImage(5)).type, 'image/png');
  assert.deepEqual(await api.reportBroadcast(5, {}), { cancelled: true });
  assert.deepEqual(seen, ['POST http://api.test/v1/internal/broadcasts/next', 'GET http://api.test/v1/internal/broadcasts/5/image', 'POST http://api.test/v1/internal/broadcasts/5/progress']);
  for (const down of [make(async () => { throw new TypeError('x'); }), make(async () => new Response('', { status: 500 }))]) {
    assert.deepEqual([await down.nextBroadcast({}), await down.broadcastImage(5), await down.reportBroadcast(5, {})], [null, null, null]);
  }
});

test('Telegram gets a picture as a form, with the buttons as JSON', async () => {
  let body;
  const tg = new Telegram({ token: TOKEN, fetchImpl: async (_, init) => ((body = init.body), assert.equal(init.headers, undefined), Response.json({ ok: true, result: 1 })) });
  await tg.call('sendPhoto', { chat_id: 1, photo: new Blob(['png'], { type: 'image/png' }), reply_markup: { a: 1 }, caption: undefined });
  assert.equal(body.get('chat_id'), '1');
  assert.equal(body.get('reply_markup'), '{"a":1}');
  assert.equal(await body.get('photo').text(), 'png');
  assert.equal(body.has('caption'), false);
});
