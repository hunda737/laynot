import { changedFields, mustSharePhone, profileGaps, waitForPhone } from '../completeProfile';

describe('profileGaps', () => {
  it('names what is missing', () => {
    expect(profileGaps(null)).toEqual({ phone: false, adult: false });
    expect(profileGaps({ phone: null, adult: false })).toEqual({ phone: true, adult: true });
    expect(profileGaps({ phone: '+251911234567', adult: true })).toEqual({ phone: false, adult: false });
  });
});

describe('mustSharePhone', () => {
  const none = { phone: null };
  it('blocks only a signed-in Telegram player without a number', () => {
    expect(mustSharePhone(true, true, none)).toBe(true);
    expect(mustSharePhone(true, true, { phone: '+251911234567' })).toBe(false);
    expect(mustSharePhone(true, true, null)).toBe(false); // signed out: signing in comes first
    expect(mustSharePhone(true, false, none)).toBe(false); // a browser can't share one
    expect(mustSharePhone(false, true, none)).toBe(false); // Demo
  });
});

describe('changedFields', () => {
  const user = { displayName: 'Hana', adult: true };
  it('sends only what the player changed, and lets them untick 18+', () => {
    expect(changedFields(user, { name: ' Hana ', adult: true })).toEqual({});
    expect(changedFields(user, { name: 'Hanna', adult: false })).toEqual({ displayName: 'Hanna', adult: false });
  });
});

describe('waitForPhone', () => {
  const sleep = jest.fn(async () => {});
  it('keeps asking until the number is there, through failures', async () => {
    const fetchUser = jest
      .fn()
      .mockResolvedValueOnce({ phone: null })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ phone: '+251911234567' });
    await expect(waitForPhone(fetchUser, { sleep })).resolves.toEqual({ phone: '+251911234567' });
    expect(fetchUser).toHaveBeenCalledTimes(3);
  });

  it('gives up after its tries, or when the screen is gone', async () => {
    const fetchUser = jest.fn(async () => ({ phone: null }));
    await expect(waitForPhone(fetchUser, { sleep, tries: 4 })).resolves.toBeNull();
    expect(fetchUser).toHaveBeenCalledTimes(4);
    await expect(waitForPhone(fetchUser, { sleep, stopped: () => true })).resolves.toBeNull();
    expect(fetchUser).toHaveBeenCalledTimes(4);
  });
});
