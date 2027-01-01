/* eslint-disable @typescript-eslint/no-require-imports -- mock factories can't use imports */
import { act, createElement, type ReactElement } from 'react';

import { ReportQuestion } from '@/components/ReportQuestion';
import { ApiError } from '@/services/api/contracts';
import { useReports } from '@/store/useReportsStore';

const { createRoot } = require('test-renderer') as { createRoot: () => { render: (el: ReactElement) => void; unmount: () => void } };

type Props = Record<string, unknown>;
/** The screen as it was last drawn: buttons, reasons and the note box by label, and the texts. */
let mockSeen: { pressable: Record<string, Props>; note?: Props; texts: string[] };
let mockLive = true;
let mockReady = true;
const mockReport = jest.fn(async (..._args: unknown[]) => ({ reported: true }));

jest.mock('react-native', () => {
  const Box = ({ children }: { children?: unknown }) => children ?? null;
  // A reason row: its last child is the label.
  const Pressable = ({ children, onPress, accessibilityRole }: Props & { children: unknown }) => {
    if (accessibilityRole === 'radio') {
      const label = (children as { props: { children?: string } }[])[1].props.children as string;
      mockSeen.pressable[label] = { onPress };
    }
    return children;
  };
  const Modal = ({ visible, children }: { visible: boolean; children: unknown }) => (visible ? children : null);
  return { View: Box, ScrollView: Box, Modal, Pressable, StyleSheet: { create: (s: unknown) => s } };
});
jest.mock('@/components/Field', () => ({
  Field: (p: Props) => {
    mockSeen.note = p;
    return null;
  },
}));
jest.mock('@/components/motion', () => ({ PopIn: ({ children }: { children?: unknown }) => children ?? null }));
jest.mock('@/components/ui', () => ({
  Icon: () => null,
  Button: (p: Props) => {
    mockSeen.pressable[p.label as string] = p;
    return null;
  },
  Txt: ({ children }: { children: unknown }) => {
    mockSeen.texts.push(String(children));
    return null;
  },
}));
jest.mock('@/i18n', () => ({ useT: () => ({ t: (key: string) => key }) }));
jest.mock('@/theme/useTheme', () => ({ useTheme: () => ({ colors: {} }) }));
jest.mock('@/services/api', () => ({ useWantsLive: () => mockLive }));
jest.mock('@/hooks/useApiData', () => ({ useApiReady: () => mockReady }));
jest.mock('@/services/api/core', () => ({ reportQuestion: (...a: unknown[]) => mockReport(...a) }));
jest.mock('@/store/useSessionStore', () => ({ useSession: () => 7 }));

let root: ReturnType<typeof createRoot>;
const blank = () => ({ pressable: {}, texts: [] as string[] });
/** Do something with the screen, and keep what is drawn because of it. */
const step = (what: () => void) =>
  act(async () => {
    const was = mockSeen;
    mockSeen = { ...was, pressable: { ...was.pressable }, texts: [] };
    what();
  });
const press = (label: string) => step(() => (mockSeen.pressable[label].onPress as () => void)());
const draw = async () => {
  mockSeen = blank();
  root = createRoot();
  await step(() => root.render(createElement(ReportQuestion, { questionId: 'books-1' })));
};

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  jest.clearAllMocks();
  mockLive = true;
  mockReady = true;
  useReports.setState({ sent: {} });
});
afterEach(() => act(async () => root.unmount()));

describe('reporting a question', () => {
  it('offers nothing in Demo', async () => {
    mockLive = false;
    await draw();
    expect(mockSeen.pressable).toEqual({});
  });

  it('offers nothing when signed out', async () => {
    mockReady = false;
    await draw();
    expect(mockSeen.pressable).toEqual({});
  });

  it('sends the chosen reason and note, then says it is reported', async () => {
    await draw();
    await press('report.button');
    expect(mockSeen.pressable['report.send'].disabled).toBe(true);
    await press('report.typo');
    await step(() => (mockSeen.note!.onChangeText as (v: string) => void)(' spelling '));
    await press('report.send');
    expect(mockReport).toHaveBeenCalledWith('books-1', 'typo', 'spelling');
    expect(mockSeen.texts).toContain('report.done');
  });

  it('keeps the form and what was typed when sending fails', async () => {
    mockReport.mockRejectedValueOnce(new ApiError(0, 'network', ''));
    await draw();
    await press('report.button');
    await press('report.other');
    await step(() => (mockSeen.note!.onChangeText as (v: string) => void)('broken'));
    await press('report.send');
    expect(mockSeen.texts).toContain('report.failed');
    expect(mockSeen.note!.value).toBe('broken');
    await press('report.send');
    expect(mockReport).toHaveBeenLastCalledWith('books-1', 'other', 'broken');
    expect(mockSeen.texts).toContain('report.done');
  });

  it('counts an earlier open report as reported', async () => {
    mockReport.mockRejectedValueOnce(new ApiError(409, 'already_reported', ''));
    await draw();
    await press('report.button');
    await press('report.unclear');
    await press('report.send');
    expect(mockSeen.texts).toContain('report.done');
  });
});
