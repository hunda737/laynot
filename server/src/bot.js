import { sendQuiz } from './content.js';
import { COMMANDS, LANGS, t } from './messages.js';
import { EVENT_START } from './notify.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const HOURS = [17, 19, 21];
/** How long someone who came by the event link, but shared no number yet, is still taken to that event. */
const EVENT_KEPT_MS = 24 * 3_600_000;
const ALLOWED_UPDATES = ['message', 'callback_query', 'my_chat_member'];

/** What to say for each answer of the Go API. Anything else is "try again later". */
const CONTACT_REPLIES = {
  linked: 'contactSaved',
  already_linked: 'contactSaved',
  merged: 'contactSaved',
  phone_in_use: 'contactInUse',
  phone_locked: 'contactLocked',
  phone_invalid: 'contactNotEthiopian',
};

/** After these answers the account has a phone number, so the player is let in. */
const HAS_PHONE = new Set(['linked', 'already_linked', 'merged', 'phone_locked']);

/** What works before sharing a phone number: finding your ID, choosing a language and stopping messages. */
const OPEN_COMMANDS = new Set(['id', 'language', 'stop']);

/** "/start@laynot_bot hello" becomes { name: 'start', args: 'hello' }. Null if it is not a command. */
export function parseCommand(text) {
  const m = /^\/([A-Za-z_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/.exec(text ?? '');
  return m ? { name: m[1].toLowerCase(), args: m[2] ?? '' } : null;
}

export class Bot {
  #stopped = false;

  constructor({ cfg, tg, sender, notifier, db, admin, content, backend, now = Date.now }) {
    Object.assign(this, { cfg, tg, sender, notifier, db, admin, content, backend, now });
  }

  /** Make the bot self-explanatory: menu button, commands and descriptions, in both languages. */
  async setup() {
    const attempt = async (method, params) => {
      try {
        await this.tg.call(method, params);
      } catch (e) {
        console.error(`Setup step failed: ${e.message}`);
      }
    };
    await attempt('deleteWebhook', {}); // polling and a webhook can't both be on
    // The menu button would open the game before a phone number is shared, so players get theirs one by one.
    await attempt('setChatMenuButton', { menu_button: this.cfg.apiUrl ? { type: 'commands' } : this.#playMenu() });
    for (const lang of LANGS) {
      const scope = lang === 'en' ? {} : { language_code: lang }; // no code = the default for everyone else
      await attempt('setMyCommands', { commands: COMMANDS.map((c) => ({ command: c.command, description: c[lang] })), ...scope });
      await attempt('setMyDescription', { description: t(lang, 'description'), ...scope });
      await attempt('setMyShortDescription', { short_description: t(lang, 'shortDescription'), ...scope });
    }
  }

  #playMenu() {
    return { type: 'web_app', text: 'Play', web_app: { url: this.cfg.webUrl } };
  }

  /** This player's phone number is saved: from now on they get Play instead of the share button. */
  async #unlock(user) {
    this.db.setPhoneOk(user.id);
    user.phone_ok = 1;
    await this.sender
      .send('setChatMenuButton', { chat_id: user.chat_id ?? user.id, menu_button: this.#playMenu() })
      .catch((e) => console.error(`Menu button failed: ${e.message}`));
  }

  /** True when this player still has to share a phone number. They may have done it before we kept track. */
  async #mustShare(user) {
    if (!this.notifier.locked(user)) return false;
    if (!(await this.backend.withPhone([user.id]))?.has(user.id)) return true;
    await this.#unlock(user);
    return false;
  }

  /** Let in everyone who shared a number before the bot kept track of it. False when the Go API can't say yet. */
  async syncPhones() {
    if (!this.cfg.apiUrl) return true;
    const waiting = this.db.withoutPhone();
    for (let i = 0; i < waiting.length; i += 500) {
      const batch = waiting.slice(i, i + 500);
      const have = await this.backend.withPhone(batch.map((u) => u.id));
      if (!have) return false;
      for (const user of batch) if (have.has(user.id)) await this.#unlock(user);
    }
    return true;
  }

  async handleUpdate(update) {
    try {
      if (update.message) await this.#onMessage(update.message);
      else if (update.callback_query) await this.#onCallback(update.callback_query);
      else if (update.my_chat_member) this.#onMembership(update.my_chat_member);
    } catch (e) {
      console.error(`Update ${update.update_id} failed:`, e);
    }
  }

  async #reply(user, text, options) {
    return this.notifier.toUser(user, text, options);
  }

  async #onMessage(message) {
    if (message.chat?.type !== 'private' || !message.from || message.from.is_bot) return;
    const user = this.db.upsertChatUser(message.from, this.now(), this.cfg.defaultTz);
    if (message.contact) return void (await this.#onContact(user, message));
    const cmd = parseCommand(message.text);

    if (this.admin.isAdmin(user.id) && (await this.admin.onCommand(user, message, cmd))) return;

    if (cmd?.name === 'start' && cmd.args.trim() === EVENT_START) {
      user.event_at = this.now();
      this.db.setEventAt(user.id, user.event_at); // kept on disk: sharing a number may come after a restart
    }

    if (!OPEN_COMMANDS.has(cmd?.name) && (await this.#mustShare(user))) {
      return void (await this.#reply(user, t(user.lang, 'askPhone')));
    }

    switch (cmd?.name) {
      case 'help':
        return void (await this.#reply(user, t(user.lang, 'help')));
      case 'id':
        return void (await this.#reply(user, `Your Telegram ID: <code>${user.id}</code>`, { markup: false }));
      case 'remind':
        return void (await this.#sendRemindMenu(user));
      case 'stop':
        this.db.setRemindOn(user.id, false);
        return void (await this.#reply(user, t(user.lang, 'stopped'), { markup: false }));
      case 'language':
        return void (await this.#sendLanguageMenu(user));
      case 'quiz':
        return void (await this.#sendQuiz(user));
      case 'top':
        return void (await this.#reply(user, await this.content.topText(user.lang, this.now())));
      default:
        // /start, /play, and anything else.
        return void (await this.#welcome(user));
    }
  }

  /** The welcome with Play, or for someone who came by the event link, the button into the live game. */
  async #welcome(user) {
    const forEvent = user.event_at !== null && this.now() - user.event_at < EVENT_KEPT_MS;
    if (user.event_at !== null) this.db.setEventAt(user.id, null);
    if (forEvent) await this.#reply(user, t(user.lang, 'eventReady'), { replyMarkup: this.notifier.eventMarkup(user.lang) });
    else await this.#reply(user, t(user.lang, 'welcome'));
  }

  /**
   * The player tapped "Share my phone number" in this chat or in the Mini App, and Telegram sent their contact here.
   * Anyone can also send a contact by hand, so take only the sender's own card: Telegram fills in
   * `user_id` with the owner of the number. A forwarded card may be an old one.
   */
  async #onContact(user, message) {
    const { contact } = message;
    const own = contact.user_id === message.from.id && !message.forward_origin && !message.via_bot;
    if (!own) return void (await this.#reply(user, t(user.lang, 'contactNotYours'), { markup: this.notifier.locked(user) }));
    const answer = await this.backend.shareContact(message.from, contact.phone_number);
    const text = t(user.lang, CONTACT_REPLIES[answer] ?? 'contactFailed');
    if (!this.notifier.locked(user) || !HAS_PHONE.has(answer)) return void (await this.#reply(user, text));
    await this.#unlock(user);
    // One message can't both remove the share button and carry Play.
    await this.#reply(user, text, { replyMarkup: { remove_keyboard: true } });
    await this.#welcome(user);
  }

  async #sendQuiz(user) {
    const poll = this.content.quizPoll(user.lang, undefined, await this.backend.pooledQuestions());
    if (!poll) return void (await this.#reply(user, t(user.lang, 'quizFallback')));
    try {
      await sendQuiz(this.sender, user.chat_id, poll, { reply_markup: this.notifier.playMarkup(user.lang) });
    } catch (e) {
      console.error(`Quiz poll failed: ${e.message}`);
      await this.#reply(user, t(user.lang, 'quizFallback'));
    }
  }

  // ----- /remind and /language: one message with buttons, edited in place -----

  #remindView(user) {
    const text = user.remind_on ? t(user.lang, 'remindOn', { hour: user.remind_hour }) : t(user.lang, 'remindOff');
    const hours = HOURS.map((h) => ({ text: `${user.remind_on && user.remind_hour === h ? '✓ ' : ''}${h}:00`, callback_data: `rm:h:${h}` }));
    return {
      text,
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: [[{ text: t(user.lang, user.remind_on ? 'turnOff' : 'turnOn'), callback_data: 'rm:toggle' }], hours] },
    };
  }

  async #sendRemindMenu(user) {
    await this.sender.send('sendMessage', { chat_id: user.chat_id, ...this.#remindView(user) }).catch((e) => console.error(e.message));
  }

  #languageView(lang, text) {
    return {
      text,
      reply_markup: { inline_keyboard: [[{ text: 'English', callback_data: 'lg:en' }, { text: 'አማርኛ', callback_data: 'lg:am' }]] },
    };
  }

  async #sendLanguageMenu(user) {
    await this.sender.send('sendMessage', { chat_id: user.chat_id, ...this.#languageView(user.lang, t(user.lang, 'chooseLanguage')) }).catch((e) => console.error(e.message));
  }

  async #onCallback(callback) {
    if (await this.admin.onCallback(callback)) return;
    const chatId = callback.message?.chat?.id;
    const messageId = callback.message?.message_id;
    const user = this.db.getUser(callback.from.id);
    const done = () => this.sender.send('answerCallbackQuery', { callback_query_id: callback.id }).catch(() => {});
    if (!user || !chatId) return void (await done());

    const [kind, a, b] = (callback.data ?? '').split(':');
    let view = null;
    if (kind === 'rm') {
      if (a === 'toggle') this.db.setRemindOn(user.id, !user.remind_on);
      else if (a === 'h' && HOURS.includes(Number(b))) this.db.setRemindHour(user.id, Number(b));
      view = this.#remindView(this.db.getUser(user.id));
    } else if (kind === 'lg' && LANGS.includes(a)) {
      this.db.setLang(user.id, a);
      view = this.#languageView(a, t(a, 'languageSet'));
    }
    if (view) {
      // "message is not modified" is fine: the player tapped what was already chosen.
      await this.sender.send('editMessageText', { chat_id: chatId, message_id: messageId, ...view }).catch(() => {});
    }
    await done();
    // The request for a phone number again, now in the language they chose.
    if (kind === 'lg' && view) {
      const fresh = this.db.getUser(user.id);
      if (await this.#mustShare(fresh)) await this.#reply(fresh, t(fresh.lang, 'askPhone'));
    }
  }

  /** Telegram tells us when someone blocks or unblocks the bot. */
  #onMembership(change) {
    if (change.chat?.type !== 'private') return;
    const user = this.db.getUser(change.from.id);
    if (!user) return;
    const status = change.new_chat_member?.status;
    if (status === 'kicked' || status === 'left') this.db.setStatus(user.id, 'blocked');
    else if (status === 'member') this.db.upsertChatUser(change.from, this.now(), this.cfg.defaultTz);
  }

  // ----- polling -----

  async poll() {
    let offset = 0;
    while (!this.#stopped) {
      try {
        const updates = await this.tg.call('getUpdates', { offset, timeout: 25, allowed_updates: ALLOWED_UPDATES });
        for (const update of updates) {
          offset = update.update_id + 1;
          await this.handleUpdate(update);
        }
      } catch (e) {
        if (e.code === 409) console.error('Another copy of this bot is running (Telegram answered 409). Stop it: only one can poll at a time.');
        else console.error(`getUpdates failed: ${e.message}`);
        await sleep(e.code === 409 ? 10_000 : 3_000);
      }
    }
  }

  stop() {
    this.#stopped = true;
  }
}
