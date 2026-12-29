/* eslint-disable @typescript-eslint/no-require-imports -- mock factories can't use imports */
import { createElement, type ReactElement } from 'react';

import { BUILT_IN, type Category } from '@/lib/categories';
import { useCategoriesStore } from '@/store/useCategoriesStore';
import { useGame } from '@/store/useGameStore';
import { CategoryTile as Classic } from '../classic/CategoryTile';
import { CategoryTile as Sketch } from '../sketch/CategoryTile';

// Required, not imported: react-dom's types are not installed.
const { renderToStaticMarkup } = require('react-dom/server') as { renderToStaticMarkup: (el: ReactElement) => string };

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('react-native', () => require('react-native-web'));
jest.mock('react-native-svg', () => {
  const { createElement: h, Fragment } = require('react');
  // The drawings only need to render; each shape becomes its children.
  const Shape = ({ children }: { children?: unknown }) => h(Fragment, null, children);
  return new Proxy({ __esModule: true, default: Shape }, { get: (o: Record<string, unknown>, k: string) => (k in o ? o[k] : Shape) });
});
// What each tile is built from, reduced to what it was given.
jest.mock('@/components/ui', () => ({
  Icon: ({ name }: { name: string }) => `[icon ${name}]`,
  Txt: ({ children }: { children: unknown }) => children,
}));
jest.mock('@/components/motion', () => ({ PressableScale: ({ children }: { children: unknown }) => children }));
jest.mock('@/services/telegram', () => ({ useTelegramScheme: () => null }));
let mockLive = true;
jest.mock('@/services/api', () => ({ useWantsLive: () => mockLive, wantsLive: () => mockLive }));

const SPACE: Category = { id: 'space', name: { en: 'Space', am: 'ጠፈር' }, icon: 'rocket', color: 'orange', hidden: false, questions: 40, playable: true };
const renamed = BUILT_IN.map((c) => (c.id === 'football' ? { ...c, name: { en: 'Soccer', am: 'ኳስ' } } : c));

/** The stores give a server render their first state, so the test makes that state the one it needs. */
const setUp = (list: Category[] | null, language: 'en' | 'am' = 'en') => {
  Object.assign(useCategoriesStore.getInitialState(), { list });
  Object.assign(useGame.getInitialState(), { language });
};

describe.each([
  ['classic', Classic],
  ['sketch', Sketch],
])('%s category tile', (_, Tile) => {
  const draw = (id: string) => renderToStaticMarkup(createElement(Tile, { id }));
  beforeEach(() => {
    mockLive = true;
  });

  it('draws a category added in the portal, in both languages', () => {
    setUp([SPACE, ...renamed]);
    expect(draw('space')).toContain('Space');
    expect(draw('space')).toContain('[icon rocket]');
    expect(draw('football')).toContain('Soccer');
    setUp([SPACE, ...renamed], 'am');
    expect(draw('space')).toContain('ጠፈር');
  });

  it('draws an id nobody told the app about', () => {
    setUp([SPACE]);
    for (const id of ['brandnew', 'constructor']) {
      expect(draw(id)).toContain('General');
      expect(draw(id)).toContain('[icon bulb]');
    }
  });

  it('draws every built-in category, and Demo ignores the server', () => {
    mockLive = false;
    setUp([SPACE, ...renamed]);
    for (const c of BUILT_IN) expect(draw(c.id)).toContain(c.name.en.replace('&', '&amp;'));
  });
});
