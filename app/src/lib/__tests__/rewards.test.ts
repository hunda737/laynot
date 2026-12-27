import { applyReward, rewardKey } from '../economy';

describe('applyReward', () => {
  it('pays a key once', () => {
    const first = applyReward([], 'referral:abc', 40);
    expect(first).toEqual({ paid: ['referral:abc'], coins: 40 });
    const again = applyReward(first.paid, 'referral:abc', 40);
    expect(again).toEqual({ paid: ['referral:abc'], coins: 0 });
  });

  it('pays different keys separately and remembers the newest first', () => {
    const a = applyReward([], 'duel:1', 30);
    const b = applyReward(a.paid, 'duel:2', 15);
    expect(b).toEqual({ paid: ['duel:2', 'duel:1'], coins: 15 });
  });

  it('ignores zero and negative amounts without recording the key', () => {
    expect(applyReward([], 'room:1', 0)).toEqual({ paid: [], coins: 0 });
    expect(applyReward([], 'room:1', -5)).toEqual({ paid: [], coins: 0 });
  });

  it('drops the oldest keys past the cap', () => {
    const out = applyReward(['b', 'a'], 'c', 1, 2);
    expect(out.paid).toEqual(['c', 'b']);
  });

  it('builds keys from a kind and parts', () => {
    expect(rewardKey('room', '4821', 'p1')).toBe('room:4821:p1');
  });
});
