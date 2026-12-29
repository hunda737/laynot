import { t } from './messages.js';

/** What the live event link carries. Printed on QR codes, and the same word in the app: never change it. */
export const EVENT_START = 'e_live';

/**
 * Sends messages to players and keeps the player list honest: someone who has blocked
 * the bot (Telegram answers 403) is marked, and skipped from then on.
 */
export function createNotifier({ sender, db, cfg }) {
  /** An inline button that opens the Mini App. Only works in a private chat. */
  const playMarkup = (lang) => ({ inline_keyboard: [[{ text: t(lang, 'playButton'), web_app: { url: cfg.webUrl } }]] });

  /**
   * Opens the Mini App on the live event. A web_app button can't carry Telegram's start_param,
   * so the app reads this one from the page address.
   */
  const eventMarkup = (lang) => {
    const url = new URL(cfg.webUrl);
    url.searchParams.set('startapp', EVENT_START);
    return { inline_keyboard: [[{ text: t(lang, 'eventButton'), web_app: { url: url.href } }]] };
  };

  /** The big button under the message box that sends the player's own number to this chat. */
  const shareMarkup = (lang) => ({
    keyboard: [[{ text: t(lang, 'sharePhoneButton'), request_contact: true }]],
    resize_keyboard: true,
    is_persistent: true,
  });

  /**
   * True until this player has shared their phone number: they get the share button instead of Play.
   * Without the Go API there is nowhere to keep a number, so nobody is asked.
   */
  const locked = (user) => !!cfg.apiUrl && !user.phone_ok;

  /** A link button for places where web_app buttons are not allowed, like channels. */
  const linkMarkup = (lang = 'en') => {
    if (!cfg.botUsername || !cfg.shortName) return undefined;
    return { inline_keyboard: [[{ text: t(lang, 'openButton'), url: `https://t.me/${cfg.botUsername}/${cfg.shortName}` }]] };
  };

  /** Text to one player, with Play (or the share button) under it. Returns 'sent', 'blocked' or 'failed'. Never throws. */
  async function toUser(user, text, { html = true, markup = true, replyMarkup } = {}) {
    const buttons = replyMarkup ?? (markup ? (locked(user) ? shareMarkup(user.lang) : playMarkup(user.lang)) : null);
    return deliver(user, 'sendMessage', {
      text,
      ...(html ? { parse_mode: 'HTML' } : {}),
      ...(buttons ? { reply_markup: buttons } : {}),
      link_preview_options: { is_disabled: true },
    });
  }

  /** Any kind of message to one player. `onResult` gets Telegram's reply. Returns 'sent', 'blocked' or 'failed'. Never throws. */
  async function deliver(user, method, params, onResult = () => {}) {
    try {
      onResult(await sender.send(method, { chat_id: user.chat_id ?? user.id, ...params }));
      return 'sent';
    } catch (e) {
      if (e.code === 403 || (e.code === 400 && /chat not found/i.test(e.description ?? ''))) {
        db.setStatus(user.id, 'blocked');
        return 'blocked';
      }
      console.error(`Could not message ${user.id}: ${e.message}`);
      return 'failed';
    }
  }

  return { toUser, deliver, playMarkup, eventMarkup, shareMarkup, linkMarkup, locked };
}
