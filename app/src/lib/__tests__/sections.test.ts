import { hiddenSections, sectionFlags, sectionOfPath, SECTIONS } from '../sections';

describe('sections', () => {
  it('knows which section a screen belongs to', () => {
    expect(sectionOfPath('/daily/play')).toBe('daily');
    expect(sectionOfPath('/topics/flags')).toBe('categories');
    expect(sectionOfPath('/games')).toBe('games');
    expect(sectionOfPath('/duel/join')).toBe('duels');
    expect(sectionOfPath('/live/1234')).toBe('live');
    expect(sectionOfPath('/ranks')).toBe('leaderboard');
    for (const path of ['/', '/home', '/profile', '/settings', '/signup', '/friends', '/invite']) expect(sectionOfPath(path)).toBeNull();
  });

  it('hides only what the server says is off', () => {
    expect(hiddenSections({ sections: { games: false, daily: true, later: false } })).toEqual(['games']);
    for (const odd of [null, undefined, {}, 'x', { sections: null }, { sections: { games: 'no' } }]) expect(hiddenSections(odd)).toEqual([]);
    const flags = sectionFlags(['games']);
    expect(SECTIONS.filter((id) => !flags[id])).toEqual(['games']);
  });
});
