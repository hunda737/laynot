export type SignupScreen = 'telegramProfile' | 'openTelegram' | 'demoForm';

/**
 * What the sign-up screen shows. Real accounts exist only through Telegram, so in Live mode a player
 * either completes their Telegram account or is sent to the bot. Only Demo has a (pretend) phone form.
 */
export function signupScreen(live: boolean, inTelegram: boolean): SignupScreen {
  if (!live) return 'demoForm';
  return inTelegram ? 'telegramProfile' : 'openTelegram';
}
