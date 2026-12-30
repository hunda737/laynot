/* eslint-disable @typescript-eslint/no-require-imports -- mock factories can't use imports */
import { act, createElement, type ReactElement } from 'react';

import LiveHome from '@/app/live';
import type { RoomOptions } from '@/services/api';

const { createRoot } = require('test-renderer') as { createRoot: () => { render: (el: ReactElement) => void; unmount: () => void } };

type Props = Record<string, unknown>;
interface Seen {
  fields: Record<string, Props>;
  buttons: Record<string, Props>;
  texts: string[];
}
/** The screen as it was last drawn: fields and buttons by label, and the texts. */
let mockSeen: Seen;
let mockOptions: RoomOptions;
const mockCreate = jest.fn(async (..._args: unknown[]) => ({ code: '4821' }));
const mockCount = jest.fn(async (..._args: unknown[]) => ({ total: 30, left: 4 }));

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('react-native', () => {
  const Box = ({ children }: { children?: unknown }) => children ?? null;
  // A topic chip: its only child is the label.
  const Pressable = ({ children, onPress, accessibilityState }: { children: { props: { children: string } }; onPress: () => void; accessibilityState: Props }) => {
    mockSeen.buttons[children.props.children] = { onPress, ...accessibilityState };
    return children;
  };
  return { View: Box, Pressable, StyleSheet: { create: (s: unknown) => s } };
});
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('@/components/Field', () => ({
  Field: (p: Props) => {
    mockSeen.fields[p.label as string] = p;
    return null;
  },
}));
jest.mock('@/components/lobby/NextGame', () => ({ NextGame: () => null }));
jest.mock('@/components/motion', () => {
  const Box = ({ children }: { children?: unknown }) => children ?? null;
  return { FadeInUp: Box, PopIn: Box, Shake: Box };
});
jest.mock('@/components/ui', () => {
  const Box = ({ children }: { children?: unknown }) => children ?? null;
  return {
    Badge: () => null,
    Icon: () => null,
    TopBar: () => null,
    Card: Box,
    HeroCard: Box,
    Screen: Box,
    Button: (p: Props) => {
      mockSeen.buttons[p.label as string] = p;
      return null;
    },
    Txt: ({ children }: { children: unknown }) => {
      mockSeen.texts.push(String(children));
      return null;
    },
  };
});
jest.mock('@/components/RequireSignIn', () => ({ requireSignIn: (c: unknown) => c }));
jest.mock('@/i18n', () => ({
  useT: () => ({ t: (key: string, v: Props = {}) => [key, ...Object.values(v)].join(' '), L: (x: { en: string }) => x.en }),
}));
jest.mock('@/store/useGameStore', () => ({ useGame: () => ({ played: 0, wins: 0 }) }));
jest.mock('@/theme/useTheme', () => ({ useTheme: () => ({ colors: {} }) }));
jest.mock('@/hooks/useRoomOptions', () => ({ useRoomOptions: () => ({ data: mockOptions, failed: false, refresh: jest.fn() }) }));
jest.mock('@/hooks/useApiData', () => {
  const React = require('react');
  return {
    useApiData: (key: string, load: () => Promise<unknown>, { enabled }: { enabled: boolean }) => {
      const [data, setData] = React.useState(null);
      React.useEffect(() => {
        if (enabled) void load().then(setData);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- as the real hook: only a new key loads again
      }, [key, enabled]);
      return { data };
    },
  };
});
jest.mock('@/services/api', () => ({
  useIsLive: () => true,
  getApi: () => ({ rooms: { create: (...a: unknown[]) => mockCreate(...a), poolCount: (...a: unknown[]) => mockCount(...a) } }),
}));

const options: RoomOptions = {
  canCreate: true,
  canChoose: true,
  minPlayers: 2,
  maxPlayers: 20,
  questions: 7,
  minQuestions: 3,
  maxQuestions: 20,
  pools: [
    { id: 1, name: 'Finals', active: true, usable: 20, total: 20, left: 13 },
    { id: 2, name: 'Music', active: false, usable: 12, total: 12, left: 12 },
  ],
  categories: [{ id: 'science', name: { en: 'Science', am: 'ሳይንስ' }, usable: 40 }],
};
const FINALS = 'live.activePool Finals';
const COUNT = 'live.questionCount';

let root: ReturnType<typeof createRoot>;
/** Do something with the screen as it is, and keep what is drawn because of it. */
const step = (what: (was: Seen) => void) =>
  act(async () => {
    const was = mockSeen;
    mockSeen = { fields: { ...was.fields }, buttons: { ...was.buttons }, texts: [] };
    what(was);
  });
const press = (label: string) => step((was) => (was.buttons[label].onPress as () => void)());
const type = (label: string, text: string) => step((was) => (was.fields[label].onChangeText as (t: string) => void)(text));
const open = async (over: Partial<RoomOptions> = {}) => {
  mockOptions = { ...options, ...over };
  mockSeen = { fields: {}, buttons: {}, texts: [] };
  root = createRoot();
  await step(() => root.render(createElement(LiveHome)));
};
const selected = () => Object.entries(mockSeen.buttons).flatMap(([label, p]) => (p.selected ? [label] : []));

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => jest.clearAllMocks());
afterEach(() => act(async () => root.unmount()));

describe('an admin opening a room', () => {
  it('starts on the active pool with the number of questions set in the portal', async () => {
    await open();
    expect(selected()).toEqual([FINALS]);
    expect(mockSeen.fields[COUNT].placeholder).toBe('7');
    expect(mockSeen.texts).toContain('live.poolLeft 13 20');
    await press('live.host');
    expect(mockCreate).toHaveBeenCalledWith({ maxPlayers: 20 });
  });

  it('combines pools and picks the number of questions', async () => {
    await open();
    await press('Music');
    expect(selected()).toEqual([FINALS, 'Music']);
    expect(mockCount).toHaveBeenCalledWith([1, 2]);
    expect(mockSeen.texts).toContain('live.poolEnding 4 30');
    await type(COUNT, '12');
    await press('live.host');
    expect(mockCreate).toHaveBeenCalledWith({ poolIds: [1, 2], maxPlayers: 20, questions: 12 });
  });

  it('refuses a number out of range', async () => {
    await open();
    await type(COUNT, '21');
    expect(mockSeen.fields[COUNT].error).toBe('live.sizeRange 3 20');
    expect(mockSeen.buttons['live.host'].disabled).toBe(true);
  });

  it('warns when the pool is smaller than the chosen game', async () => {
    await open();
    await press('Music');
    await press(FINALS);
    expect(selected()).toEqual(['Music']);
    await type(COUNT, '15');
    expect(mockSeen.texts).toContain('live.topicShort 12');
  });

  it('plays a category on its own', async () => {
    await open();
    await press('Music');
    await press('Science');
    expect(selected()).toEqual(['Science']);
    await press('live.host');
    expect(mockCreate).toHaveBeenCalledWith({ category: 'science', maxPlayers: 20 });
  });

  it('gives a host who is not an admin nothing to choose', async () => {
    await open({ canChoose: false, pools: [], categories: [] });
    expect(mockSeen.fields[COUNT]).toBeUndefined();
    await press('live.host');
    expect(mockCreate).toHaveBeenCalledWith(undefined);
  });
});
