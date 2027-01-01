import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildQuizPoll, createContent, randomQuizPoll, runChannelJobs, sendQuiz, weeklyBoard } from '../src/content.js';
import { createBackend } from '../src/backend.js';
import { QUESTIONS, seeded } from '../src/shared.js';
import { makeBot, person } from './helpers.js';

const question = (overrides = {}) => ({
  id: 'x',
  text: { en: 'Which grain is used for injera?', am: 'ለእንጀራ የሚውለው እህል?' },
  choices: [
    { en: 'Teff', am: 'ጤፍ' },
    { en: 'Wheat', am: 'ስንዴ' },
    { en: 'Maize', am: 'በቆሎ' },
    { en: 'Rice', am: 'ሩዝ' },
  ],
  fact: { en: 'Teff is tiny.', am: 'ጤፍ ትንሽ ነው።' },
  ...overrides,
});

test('quiz poll keeps the right answer where the shuffle put it', () => {
  for (let seed = 0; seed < 25; seed++) {
    const poll = buildQuizPoll(question(), 'en', seeded(`s${seed}`));
    assert.equal(poll.options[poll.correct_option_id], 'Teff');
    assert.deepEqual([...poll.options].sort(), ['Maize', 'Rice', 'Teff', 'Wheat']);
    assert.equal(poll.type, 'quiz');
  }
});

test('quiz poll speaks the chosen language', () => {
  const poll = buildQuizPoll(question(), 'am', seeded('am'));
  assert.equal(poll.question, 'ለእንጀራ የሚውለው እህል?');
  assert.equal(poll.options[poll.correct_option_id], 'ጤፍ');
});

test("quiz poll respects Telegram's limits", () => {
  assert.equal(buildQuizPoll(question({ text: { en: 'x'.repeat(301), am: 'y' } }), 'en'), null);
  assert.equal(buildQuizPoll(question({ choices: [{ en: 'z'.repeat(101), am: 'z' }, ...question().choices.slice(1)] }), 'en'), null);
  const long = buildQuizPoll(question({ fact: { en: 'f'.repeat(500), am: 'f' } }), 'en');
  assert.equal(long.explanation.length, 200);
  assert.ok(long.explanation.endsWith('…'));
});

test('every question in the real bank either fits Telegram or is skipped, and the answer is right', () => {
  let fits = 0;
  for (const q of QUESTIONS) {
    for (const lang of ['en', 'am']) {
      const poll = buildQuizPoll(q, lang, seeded(q.id));
      if (!poll) continue;
      fits++;
      assert.equal(poll.options[poll.correct_option_id], q.choices[0][lang] || q.choices[0].en, q.id);
      assert.ok(poll.question.length <= 300 && poll.explanation.length <= 200 && poll.options.every((o) => o.length <= 100), q.id);
    }
  }
  assert.ok(fits > QUESTIONS.length, `most questions fit (${fits} polls)`);
});

test('a random quiz poll is always available', () => {
  assert.ok(randomQuizPoll('en'));
  assert.ok(randomQuizPoll('am'));
});

test.describe('weekly board', () => {
  const week = ['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22'];
  const rows = (id, name, scores) => scores.map((score, i) => ({ user_id: id, name, day: week[i], score }));

  test('counts the best 5 of 7 days and sorts by it', () => {
    const board = weeklyBoard(
      [...rows(1, 'Abel T.', [100, 200, 300, 400, 500, 600, 700]), ...rows(2, 'Meron A.', [1000, 10])],
      week,
    );
    // Abel's best five are 700+600+500+400+300.
    assert.deepEqual(board.map((e) => [e.name, e.score, e.days]), [['Abel T.', 2500, 7], ['Meron A.', 1010, 2]]);
  });

  test('ignores days outside the week', () => {
    const board = weeklyBoard([{ user_id: 1, name: 'A', day: '2026-11-09', score: 999 }], week);
    assert.deepEqual(board, []);
  });

  test('the prize rule needs at least 3 days', () => {
    const board = weeklyBoard([...rows(1, 'Two days', [900, 900]), ...rows(2, 'Three days', [100, 100, 100])], week, { minDays: 3 });
    assert.deepEqual(board.map((e) => e.name), ['Three days']);
  });

  test('ties sort by name', () => {
    const board = weeklyBoard([...rows(2, 'Zed', [100]), ...rows(1, 'Abe', [100])], week);
    assert.deepEqual(board.map((e) => e.name), ['Abe', 'Zed']);
  });
});

test.describe('channel jobs', () => {
  const utc = (day, hour, minute = 0) => Date.UTC(2026, 10, day, hour, minute);

  test('post the Daily Challenge once a day at 08:00 Ethiopian time', async () => {
    const ctx = makeBot({ channelId: '@laynot_news' });
    const run = (now) => runChannelJobs({ ...ctx, now });

    await run(utc(17, 4, 59)); // 07:59 local: too early
    assert.equal(ctx.tg.of('sendMessage').length, 0);

    await run(utc(17, 5, 0)); // 08:00 local
    const post = ctx.tg.of('sendMessage')[0].params;
    assert.equal(post.chat_id, '@laynot_news');
    assert.match(post.text, /Daily Challenge #17/);
    assert.match(post.text, /ዕለታዊ ፈተና #17/);
    assert.equal(post.reply_markup.inline_keyboard[0][0].url, 'https://t.me/laynot_bot/myapp');
    assert.equal(ctx.tg.of('sendPoll').length, 1);

    await run(utc(17, 5, 1));
    await run(utc(17, 7, 0));
    assert.equal(ctx.tg.of('sendMessage').length, 1);

    await run(utc(18, 5, 0)); // next day
    assert.equal(ctx.tg.of('sendMessage').length, 2);
  });

  test('do nothing without a channel', async () => {
    const ctx = makeBot();
    await runChannelJobs({ ...ctx, now: utc(17, 5) });
    assert.equal(ctx.tg.calls.length, 0);
  });

  test("Monday morning posts last week's winners, who need 3 days", async () => {
    const ctx = makeBot({ channelId: '@laynot_news' });
    const play = (id, name, days) => {
      ctx.db.upsertChatUser(person(id, { first_name: name, last_name: '' }), Date.now(), 180);
      for (const day of days) {
        ctx.db.upsertEventUser(person(id, { first_name: name, last_name: '' }), { tz: 180, lastDay: day, streak: 1, best: 1, today: { day, score: 1000, correct: 8 }, name: '' }, Date.UTC(2026, 10, 1), 180);
      }
    };
    play(1, 'Abel', ['2026-11-09', '2026-11-10', '2026-11-11']);
    play(2, 'Meron', ['2026-11-09', '2026-11-10']); // only two days
    // Monday 2026-11-16 at 09:00 local = 06:00 UTC. The week that just ended is 11-09 to 11-15.
    await runChannelJobs({ ...ctx, now: utc(16, 6, 0) });
    const winners = ctx.tg.of('sendMessage').find((c) => /top players/.test(c.params.text));
    assert.ok(winners);
    assert.match(winners.params.text, /Abel/);
    assert.doesNotMatch(winners.params.text, /Meron/);

    await runChannelJobs({ ...ctx, now: utc(16, 6, 30) });
    assert.equal(ctx.tg.of('sendMessage').filter((c) => /top players/.test(c.params.text)).length, 1);
  });
});

test('a random quiz poll never uses a question kept back for Live Rooms', () => {
  const [keep, ...rest] = QUESTIONS;
  const skip = new Set(rest.map((q) => q.id));
  for (let seed = 0; seed < 20; seed++) assert.equal(randomQuizPoll('en', seeded(`p${seed}`), skip).question, keep.text.en);
  assert.equal(randomQuizPoll('en', Math.random, new Set(QUESTIONS.map((q) => q.id))), null);
});

test('the bot keeps the last list of pooled questions when the API is down', async () => {
  let up = true;
  const backend = createBackend({
    url: 'http://api.test',
    secret: 's'.repeat(32),
    fetchImpl: async (url, init) => {
      assert.equal(url, 'http://api.test/v1/internal/live-pools/questions');
      assert.equal(init.headers.Authorization, `Bearer ${'s'.repeat(32)}`);
      if (!up) throw new Error('down');
      return new Response(JSON.stringify({ ids: ['sci-001'] }));
    },
  });
  assert.deepEqual([...(await backend.pooledQuestions())], ['sci-001']);
  up = false;
  assert.deepEqual([...(await backend.pooledQuestions())], ['sci-001']);
});

const flag = () => QUESTIONS.find((q) => q.id === 'flag-01');

test('a flag question is posted with its flag first, and the poll replies to it', async () => {
  const calls = [];
  const sender = { send: async (method, params) => (calls.push({ method, params }), { message_id: 77 }) };
  await sendQuiz(sender, 5, buildQuizPoll(flag(), 'en', seeded('flag')));
  assert.deepEqual(calls.map((c) => c.method), ['sendPhoto', 'sendPoll']);
  assert.ok(calls[0].params.photo instanceof Blob && calls[0].params.photo.size > 0);
  assert.equal(calls[0].params.caption, undefined); // nothing that could name the country
  assert.equal(calls[1].params.reply_parameters.message_id, 77);
  assert.equal(calls[1].params.picture, undefined);
});

test('a flag that cannot be sent is not asked about, and a picture we do not have is skipped', async () => {
  const calls = [];
  const sender = { send: async (method) => (calls.push(method), Promise.reject(new Error('no'))) };
  await assert.rejects(sendQuiz(sender, 5, buildQuizPoll(flag(), 'en')));
  assert.deepEqual(calls, ['sendPhoto']);
  assert.equal(buildQuizPoll({ ...flag(), picture: '0'.repeat(32) }, 'en'), null);
});

test('/top shows the app’s own board when there is a Go API, and says so when it can’t be read', async () => {
  const cfg = { defaultTz: 180 };
  const db = { scoresForDays: () => [] };
  const now = Date.UTC(2026, 10, 17, 12);
  const board = (top) => createContent({ db, cfg, backend: { weeklyBoard: async () => top } });

  assert.match(await board([{ name: 'Abel', score: 900, daysPlayed: 2 }]).topText('en', now), /Abel · 900/);
  assert.match(await board(null).topText('en', now), /can’t be read/);
  // The winners post needs the minimum number of days, and waits when the API is down.
  assert.equal(await board([{ name: 'Abel', score: 900, daysPlayed: 2 }]).winnersPost(now), null);
  assert.match(await board([{ name: 'Sara', score: 500, daysPlayed: 3 }]).winnersPost(now), /Sara · 500/);
  await assert.rejects(board(null).winnersPost(now));
});
