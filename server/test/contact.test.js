import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBackend } from '../src/backend.js';
import { makeBot, person } from './helpers.js';

const PHONE = '251911234567';
const SECRET = 'x'.repeat(40);

const contactMessage = (from, contact, extra = {}) => ({
  update_id: 1,
  message: { message_id: 10, from, chat: { id: from.id, type: 'private' }, contact: { phone_number: PHONE, first_name: 'Hana', ...contact }, ...extra },
});

/** Runs `fn` with console.error captured, and returns what was logged. */
async function logged(fn) {
  const original = console.error;
  const lines = [];
  console.error = (...args) => lines.push(args.map(String).join(' '));
  try {
    await fn();
  } finally {
    console.error = original;
  }
  return lines.join('\n');
}

test.describe('a shared contact', () => {
  test("the player's own number goes to the Go API and they are told", async () => {
    const { bot, tg, backend } = makeBot();
    await bot.handleUpdate(contactMessage(person(1), { user_id: 1 }));
    assert.deepEqual(backend.shared, [[1, PHONE]]);
    assert.match(tg.last('sendMessage').text, /saved/);
    assert.equal(tg.of('sendMessage').length, 1, 'no welcome message as well');
  });

  test('an admin can share too', async () => {
    const { bot, backend } = makeBot();
    await bot.handleUpdate(contactMessage(person(900), { user_id: 900 }));
    assert.equal(backend.shared.length, 1);
  });

  test("someone else's, an unknown or a forwarded contact is refused", async () => {
    const { bot, tg, backend } = makeBot();
    await bot.handleUpdate(contactMessage(person(1), { user_id: 2 }));
    await bot.handleUpdate(contactMessage(person(1), {}));
    await bot.handleUpdate(contactMessage(person(1), { user_id: '1' }));
    await bot.handleUpdate(contactMessage(person(1), { user_id: 1 }, { forward_origin: { type: 'user' } }));
    assert.deepEqual(backend.shared, []);
    assert.equal(tg.of('sendMessage').length, 4);
    for (const call of tg.of('sendMessage')) assert.match(call.params.text, /your own number/);
  });

  test('a contact in a group is ignored', async () => {
    const { bot, tg, backend } = makeBot();
    await bot.handleUpdate(contactMessage(person(1), { user_id: 1 }, { chat: { id: -5, type: 'group' } }));
    assert.deepEqual(backend.shared, []);
    assert.equal(tg.of('sendMessage').length, 0);
  });

  test('each refusal gets its own words, in the language of the player', async () => {
    const { bot, tg, backend } = makeBot();
    const cases = { already_linked: /saved/, merged: /saved/, phone_in_use: /another/, phone_locked: /can't be changed/, phone_invalid: /Ethiopian/, unavailable: /try again/, banned: /try again/ };
    for (const [answer, words] of Object.entries(cases)) {
      backend.answer = answer;
      await bot.handleUpdate(contactMessage(person(1), { user_id: 1 }));
      assert.match(tg.last('sendMessage').text, words, answer);
    }
    backend.answer = 'linked';
    await bot.handleUpdate(contactMessage(person(3, { language_code: 'am' }), { user_id: 3 }));
    assert.match(tg.last('sendMessage').text, /ተቀምጧል/);
  });
});

test.describe('the Go API client', () => {
  const reply = (status, body) => new Response(JSON.stringify(body), { status });
  const make = (fetchImpl) => createBackend({ url: 'http://api.test', secret: SECRET, fetchImpl, sleep: async () => {} });

  test('sends the id, the number and the secret', async () => {
    let seen;
    const api = make(async (url, init) => ((seen = { url, init }), reply(200, { status: 'merged' })));
    assert.equal(await api.shareContact({ id: 7, first_name: 'Hana', language_code: 'am' }, PHONE), 'merged');
    assert.equal(seen.url, 'http://api.test/v1/internal/telegram/contact');
    assert.equal(seen.init.headers.Authorization, `Bearer ${SECRET}`);
    assert.deepEqual(JSON.parse(seen.init.body), { telegramId: 7, phone: PHONE, firstName: 'Hana', languageCode: 'am' });
  });

  test('a refusal is final; a failure is tried again', async () => {
    let calls = 0;
    const refuse = make(async () => (calls++, reply(409, { error: { code: 'phone_in_use' } })));
    assert.equal(await refuse.shareContact({ id: 7 }, PHONE), 'phone_in_use');
    assert.equal(calls, 1);

    calls = 0;
    const flaky = make(async () => {
      if (++calls === 1) throw new TypeError('fetch failed');
      return calls === 2 ? reply(500, {}) : reply(200, { status: 'linked' });
    });
    assert.equal(await flaky.shareContact({ id: 7 }, PHONE), 'linked');
    assert.equal(calls, 3);
  });

  test('gives up after three tries, and never logs the number or the secret', async () => {
    let calls = 0;
    const log = await logged(async () => {
      const down = make(async () => {
        calls++;
        throw new TypeError(`failed for ${PHONE} ${SECRET}`);
      });
      assert.equal(await down.shareContact({ id: 7 }, PHONE), 'unavailable');
      assert.equal(await make(async () => reply(401, { error: { code: 'unauthorized' } })).shareContact({ id: 7 }, PHONE), 'unavailable');
    });
    assert.equal(calls, 3);
    assert.match(log, /BOT_API_SECRET/);
    assert.ok(!log.includes(PHONE) && !log.includes(SECRET));
  });

  test('says unavailable when it is not set up', async () => {
    const api = createBackend({ url: '', secret: '', fetchImpl: () => assert.fail('must not call') });
    assert.equal(await api.shareContact({ id: 7 }, PHONE), 'unavailable');
    assert.equal(await api.withPhone([7]), null);
  });

  test('asks who has a phone number, and gives null when the API cannot say', async () => {
    let seen;
    const api = make(async (url, init) => ((seen = { url, init }), reply(200, { withPhone: [7] })));
    assert.deepEqual(await api.withPhone([7, 8]), new Set([7]));
    assert.equal(seen.url, 'http://api.test/v1/internal/telegram/phones');
    assert.deepEqual(JSON.parse(seen.init.body), { telegramIds: [7, 8] });
    await logged(async () => {
      assert.equal(await make(async () => reply(500, {})).withPhone([7]), null);
      assert.equal(await make(async () => { throw new TypeError('x'); }).withPhone([7]), null);
    });
  });
});
