import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Db } from '../src/db.js';
import { makeBot, NOW, person, privateMessage } from './helpers.js';

const make = () => makeBot({ apiUrl: 'http://api.test' });
const share = (from, extra = {}) => ({
  update_id: 1,
  message: { message_id: 10, from, chat: { id: from.id, type: 'private' }, contact: { phone_number: '251911234567', first_name: 'Hana', user_id: from.id, ...extra } },
});
const asksForPhone = (params) => params.reply_markup?.keyboard?.[0][0].request_contact === true;
const opensGame = (params) => !!params.reply_markup?.inline_keyboard?.[0][0].web_app;

test('until a phone number is shared, everything that leads to the game asks for it', async () => {
  const { bot, tg } = make();
  for (const text of ['/start', '/play', '/help', '/quiz', '/top', '/remind', 'hello']) {
    await bot.handleUpdate(privateMessage(person(1), text));
    assert.ok(asksForPhone(tg.last('sendMessage')), text);
    assert.match(tg.last('sendMessage').text, /share your phone number/, text);
  }
  assert.equal(tg.of('sendPoll').length, 0);
  assert.ok(!tg.of('sendMessage').some((c) => opensGame(c.params)));
});

test('sharing it removes the button, gives Play and the menu button, and is remembered', async () => {
  const { bot, tg, db } = make();
  await bot.handleUpdate(privateMessage(person(1), '/start'));
  await bot.handleUpdate(share(person(1)));
  const [, saved, welcome] = tg.of('sendMessage').map((c) => c.params);
  assert.match(saved.text, /saved/);
  assert.deepEqual(saved.reply_markup, { remove_keyboard: true });
  assert.match(welcome.text, /Welcome/);
  assert.ok(opensGame(welcome));
  assert.deepEqual(tg.last('setChatMenuButton'), { chat_id: 1, menu_button: { type: 'web_app', text: 'Play', web_app: { url: 'https://laynot.example' } } });
  assert.equal(db.getUser(1).phone_ok, 1);

  await bot.handleUpdate(privateMessage(person(1), '/play'));
  assert.ok(opensGame(tg.last('sendMessage')));
});

test('a refused number, a stranger\'s card or a server that is down keeps the share button', async () => {
  const { bot, tg, db, backend } = make();
  for (const answer of ['phone_in_use', 'phone_invalid', 'unavailable', 'banned']) {
    backend.answer = answer;
    await bot.handleUpdate(share(person(1)));
    assert.ok(asksForPhone(tg.last('sendMessage')), answer);
  }
  backend.answer = 'linked';
  await bot.handleUpdate(share(person(1), { user_id: 2 }));
  assert.ok(asksForPhone(tg.last('sendMessage')));
  assert.equal(db.getUser(1).phone_ok, 0);
});

test('an account that already has a different number is let in', async () => {
  const { bot, tg, backend } = make();
  backend.answer = 'phone_locked';
  await bot.handleUpdate(share(person(1)));
  assert.ok(opensGame(tg.last('sendMessage')));
});

test('someone who shared before the bot kept track is not asked again', async () => {
  const { bot, tg, backend } = make();
  backend.phones.add(1);
  await bot.handleUpdate(privateMessage(person(1), '/start'));
  assert.ok(opensGame(tg.last('sendMessage')));
  backend.phones = null; // the API is down now: remembered here
  await bot.handleUpdate(privateMessage(person(1), '/start'));
  assert.ok(opensGame(tg.last('sendMessage')));
});

test('/id, /language and /stop work without a number, and the request follows the new language', async () => {
  const { bot, tg, db } = make();
  await bot.handleUpdate(privateMessage(person(1), '/id'));
  assert.match(tg.last('sendMessage').text, /Telegram ID/);
  await bot.handleUpdate(privateMessage(person(1), '/stop'));
  assert.equal(db.getUser(1).remind_on, 0);
  await bot.handleUpdate(privateMessage(person(1), '/language'));
  await bot.handleUpdate({ update_id: 2, callback_query: { id: 'c', from: person(1), data: 'lg:am', message: { message_id: 5, chat: { id: 1, type: 'private' } } } });
  assert.match(tg.last('sendMessage').text, /ስልክ ቁጥርዎን ያጋሩ/);
  assert.ok(asksForPhone(tg.last('sendMessage')));
});

test('reminders and other messages carry the share button instead of Play', async () => {
  const { db, notifier, tg } = make();
  const user = db.upsertChatUser(person(1), NOW, 180);
  await notifier.toUser(user, 'hi');
  assert.ok(asksForPhone(tg.last('sendMessage')));
});

test('the menu button does not open the game for everyone', async () => {
  const { bot, tg } = make();
  await bot.setup();
  assert.deepEqual(tg.last('setChatMenuButton').menu_button, { type: 'commands' });
});

test('syncPhones lets in those the API knows, and says when to try again', async () => {
  const { bot, db, tg, backend } = make();
  for (const id of [1, 2]) db.upsertChatUser(person(id), NOW, 180);
  backend.phones = null;
  assert.equal(await bot.syncPhones(), false);
  backend.phones = new Set([2]);
  assert.equal(await bot.syncPhones(), true);
  assert.deepEqual([db.getUser(1).phone_ok, db.getUser(2).phone_ok], [0, 1]);
  assert.deepEqual(tg.of('setChatMenuButton').map((c) => c.params.chat_id), [2]);
});

test('a database from before this rule is upgraded and keeps its players', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'laynot-'));
  const file = path.join(dir, 'old.db');
  try {
    const fresh = new Db(file);
    fresh.upsertChatUser(person(1), NOW, 180);
    fresh.close();
    const raw = new DatabaseSync(file);
    raw.exec('ALTER TABLE users DROP COLUMN phone_ok');
    raw.exec('ALTER TABLE users DROP COLUMN event_at');
    raw.close();
    const upgraded = new Db(file);
    assert.equal(upgraded.getUser(1).phone_ok, 0);
    assert.equal(upgraded.getUser(1).event_at, null);
    upgraded.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const EVENT_URL = 'https://laynot.example/?startapp=e_live';
const buttonUrl = (params) => params.reply_markup?.inline_keyboard?.[0][0].web_app?.url;

test('someone who came by the event link shares first, then gets the button into the live game, once', async () => {
  const { bot, tg } = make();
  await bot.handleUpdate(privateMessage(person(1), '/start e_live'));
  assert.ok(asksForPhone(tg.last('sendMessage')));
  await bot.handleUpdate(privateMessage(person(1), 'hello')); // still remembered
  await bot.handleUpdate(share(person(1)));
  assert.equal(buttonUrl(tg.last('sendMessage')), EVENT_URL);
  assert.match(tg.last('sendMessage').text, /live game/);
  await bot.handleUpdate(privateMessage(person(1), '/start'));
  assert.equal(buttonUrl(tg.last('sendMessage')), 'https://laynot.example');
});

test('with a number already, the event link gives the live game at once, in their language', async () => {
  const { bot, tg, backend } = make();
  backend.phones.add(1);
  await bot.handleUpdate(privateMessage(person(1, { language_code: 'am' }), '/start e_live'));
  assert.equal(buttonUrl(tg.last('sendMessage')), EVENT_URL);
  assert.match(tg.last('sendMessage').text, /የቀጥታ ጨዋታ/);
  assert.equal(tg.of('sendMessage').length, 1);
});

test('an event from days ago is forgotten', async () => {
  const { bot, tg, setNow } = make();
  await bot.handleUpdate(privateMessage(person(1), '/start e_live'));
  setNow(NOW + 2 * 86_400_000);
  await bot.handleUpdate(share(person(1)));
  assert.equal(buttonUrl(tg.last('sendMessage')), 'https://laynot.example');
});

test('the event is remembered across a restart of the bot', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'laynot-'));
  const file = path.join(dir, 'bot.db');
  try {
    const before = new Db(file);
    before.upsertChatUser(person(1), NOW, 180);
    before.setEventAt(1, NOW);
    before.close();
    const after = new Db(file);
    assert.equal(after.upsertChatUser(person(1), NOW + 1, 180).event_at, NOW);
    after.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
