const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Hands phone numbers that players shared in Telegram to the Go API. It proves who is calling with
 * BOT_API_SECRET. Never log the number or the secret.
 */
export function createBackend({ url, secret, fetchImpl = fetch, sleep = defaultSleep, timeoutMs = 5000, waits = [500, 1500] }) {
  /**
   * `from` is the Telegram user. The API creates their account if they never opened the app.
   * Returns the API's answer: 'linked', 'already_linked' or 'merged', or its error code
   * (such as 'phone_in_use'). 'unavailable' means it could not be reached or is not set up. Never throws.
   */
  async function shareContact(from, phone) {
    if (!url || !secret) return 'unavailable';
    for (let attempt = 0; ; attempt++) {
      let problem;
      try {
        const res = await fetchImpl(`${url}/v1/internal/telegram/contact`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
          body: JSON.stringify({
            telegramId: from.id,
            phone,
            username: from.username,
            firstName: from.first_name,
            lastName: from.last_name,
            languageCode: from.language_code,
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        const body = await res.json().catch(() => null);
        if (res.ok && body?.status) return body.status;
        if (res.status === 401) {
          console.error('The Go API refused the bot. BOT_API_SECRET must be the same in server/.env and backend/.env.');
          return 'unavailable';
        }
        if (res.status < 500 && res.status !== 429 && body?.error?.code) return body.error.code;
        problem = `HTTP ${res.status}`;
      } catch (e) {
        problem = e?.name === 'TimeoutError' ? 'timed out' : (e?.cause?.code ?? 'network error');
      }
      if (attempt >= waits.length) {
        console.error(`Could not pass a shared contact to the Go API: ${problem}`);
        return 'unavailable';
      }
      await sleep(waits[attempt]);
    }
  }

  /** Which of these Telegram ids (500 at most) have a phone number on their account. Null when the API can't say. Never throws. */
  async function withPhone(telegramIds) {
    if (!url || !secret) return null;
    try {
      const res = await fetchImpl(`${url}/v1/internal/telegram/phones`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
        body: JSON.stringify({ telegramIds }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const body = await res.json();
      if (res.ok && Array.isArray(body?.withPhone)) return new Set(body.withPhone);
      console.error(`Could not ask the Go API who shared a phone number: HTTP ${res.status}`);
    } catch (e) {
      console.error(`Could not ask the Go API who shared a phone number: ${e?.name === 'TimeoutError' ? 'timed out' : (e?.cause?.code ?? 'network error')}`);
    }
    return null;
  }

  /** One call for the broadcast worker. Returns the response, or null when it failed. Never throws. */
  async function call(method, path, body) {
    try {
      const res = await fetchImpl(`${url}/v1/internal/broadcasts/${path}`, {
        method,
        headers: { Authorization: `Bearer ${secret}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs * 3),
      });
      if (res.ok) return res;
      await res.body?.cancel();
    } catch {
      // Down or restarting. The worker asks again soon.
    }
    return null;
  }

  /** The next message from the admin portal, or null. `audience` says how many players can be written to. */
  async function nextBroadcast(audience) {
    if (!url || !secret) return null;
    const res = await call('POST', 'next', { audience });
    return (await res?.json().catch(() => null))?.job ?? null;
  }
  /** The picture as a Blob, or null. */
  async function broadcastImage(id) {
    const res = await call('GET', `${id}/image`);
    return (await res?.blob().catch(() => null)) ?? null;
  }
  /** Returns { cancelled }, or null when the report did not arrive. */
  async function reportBroadcast(id, progress) {
    const res = await call('POST', `${id}/progress`, progress);
    return (await res?.json().catch(() => null)) ?? null;
  }

  let reserved = new Set();

  /**
   * Ids of the questions reserved for Live Rooms, which /quiz must not post. When the API can't say, the last
   * list it gave. Never throws.
   */
  async function pooledQuestions() {
    if (!url || !secret) return reserved;
    try {
      const res = await fetchImpl(`${url}/v1/internal/live-pools/questions`, {
        headers: { Authorization: `Bearer ${secret}` },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const body = await res.json();
      if (res.ok && Array.isArray(body?.ids)) reserved = new Set(body.ids);
      else console.error(`Could not ask the Go API which questions are in live pools: HTTP ${res.status}`);
    } catch (e) {
      console.error(`Could not ask the Go API which questions are in live pools: ${e?.name === 'TimeoutError' ? 'timed out' : (e?.cause?.code ?? 'network error')}`);
    }
    return reserved;
  }

  /**
   * Is the Daily Challenge shown in the app? An admin can hide it, and then nobody is reminded to play it.
   * Yes when the API can't say. Never throws.
   */
  async function dailyShown() {
    if (!url) return true;
    try {
      const res = await fetchImpl(`${url}/v1/sections`, { signal: AbortSignal.timeout(timeoutMs) });
      return (await res.json())?.sections?.daily !== false;
    } catch {
      return true;
    }
  }

  /** One question to the API for the bot's own use. Null when it can't answer. Never throws. */
  async function ask(what, path, body) {
    try {
      const res = await fetchImpl(`${url}/v1/internal/${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { Authorization: `Bearer ${secret}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) return await res.json();
      console.error(`Could not ask the Go API ${what}: HTTP ${res.status}`);
      await res.body?.cancel();
    } catch (e) {
      console.error(`Could not ask the Go API ${what}: ${e?.name === 'TimeoutError' ? 'timed out' : (e?.cause?.code ?? 'network error')}`);
    }
    return null;
  }

  /**
   * Each player's streak and last day played, as the app has them. A Map by Telegram id, without those who
   * never played. Undefined when no Go API is set up, so the bot's own records are the ones to use; null
   * when it can't be reached. Never throws.
   */
  async function playStats(telegramIds) {
    if (!url || !secret) return undefined;
    const stats = new Map();
    for (let i = 0; i < telegramIds.length; i += 500) {
      const res = await ask('about streaks', 'telegram/streaks', { telegramIds: telegramIds.slice(i, i + 500) });
      if (!Array.isArray(res?.players)) return null;
      for (const p of res.players) stats.set(p.telegramId, p);
    }
    return stats;
  }

  /** The app's weekly board for the week of `day`, best first. Undefined and null as in `playStats`. */
  async function weeklyBoard(day) {
    if (!url || !secret) return undefined;
    const res = await ask('for the weekly board', `weekly/leaderboard?week=${day}`);
    return Array.isArray(res?.top) ? res.top : null;
  }

  return { dailyShown, playStats, weeklyBoard, shareContact, withPhone, nextBroadcast, broadcastImage, reportBroadcast, pooledQuestions };
}
