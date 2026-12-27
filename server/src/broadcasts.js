import { esc } from './messages.js';

const REPORT_EVERY = 25;

/** Title in bold, then the description. Both are plain text from the admin portal. */
export function broadcastText({ title, body }) {
  return [title && `<b>${esc(title)}</b>`, body && esc(body)].filter(Boolean).join('\n\n');
}

function keyboard(buttons, webUrl) {
  if (!buttons?.length) return {};
  const row = (b) => [b.kind === 'play' ? { text: b.text, web_app: { url: webUrl } } : { text: b.text, url: b.url }];
  return { reply_markup: { inline_keyboard: buttons.map(row) } };
}

/**
 * Sends one broadcast from the admin portal. Who got it is written down before each message, so after a
 * restart it continues where it stopped and nobody gets it twice.
 */
export async function runBroadcast(job, { cfg, db, notifier, backend, stopped = () => false }) {
  const text = broadcastText(job);
  const markup = keyboard(job.buttons, cfg.webUrl);

  let photo = null;
  if (job.hasImage) {
    photo = await backend.broadcastImage(job.id);
    if (!photo) return; // The Go API is away: the job stays open and comes back.
  }
  const send = (user) =>
    photo
      ? // The first message uploads the picture. The rest reuse it by its Telegram id.
        notifier.deliver(user, 'sendPhoto', { photo, caption: text, parse_mode: 'HTML', ...markup }, (reply) => {
          photo = reply?.photo?.at(-1)?.file_id ?? photo;
        })
      : notifier.deliver(user, 'sendMessage', { text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...markup });

  const before = db.portalSends(job.id);
  const done = new Set(before.map((s) => s.user_id));
  const everyone = job.testTelegramId ? [db.getUser(job.testTelegramId) ?? { id: job.testTelegramId }] : db.audience(job.audience);
  const waiting = everyone.filter((u) => !done.has(u.id));

  const counts = { total: before.length + waiting.length, sent: 0, blocked: 0, failed: 0 };
  // 'sending' means we stopped in the middle of that message and can't know: count it as failed.
  for (const s of before) counts[s.result === 'sending' ? 'failed' : s.result]++;

  let handled = 0;
  for (const user of waiting) {
    if (stopped()) return;
    if (handled++ % REPORT_EVERY === 0 && (await backend.reportBroadcast(job.id, { ...counts, done: false }))?.cancelled) return;
    db.setPortalSend(job.id, user.id, 'sending');
    const result = await send(user);
    db.setPortalSend(job.id, user.id, result);
    counts[result]++;
  }
  // If this report is lost the job comes back with nobody left to write to, and is reported again.
  await backend.reportBroadcast(job.id, { ...counts, done: true });
}

/** Ask the Go API for work every few seconds. Returns a function that stops it. */
export function startBroadcasts(deps, { intervalMs = 5000 } = {}) {
  let over = false;
  let timer;
  const tick = async () => {
    try {
      const job = await deps.backend.nextBroadcast(deps.db.audienceCounts());
      if (job && !over) await runBroadcast(job, { ...deps, stopped: () => over });
    } catch (e) {
      console.error('Broadcast failed:', e.message);
    }
    if (!over) timer = setTimeout(tick, intervalMs);
  };
  void tick();
  return () => {
    over = true;
    clearTimeout(timer);
  };
}
