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

  return { shareContact, withPhone };
}
