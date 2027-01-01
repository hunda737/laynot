/* eslint-disable @typescript-eslint/no-require-imports -- mock factories can't use imports */
import { act, createElement, type ReactElement } from 'react';

import { useStoredDaily } from '@/hooks/useStoredDaily';

const { createRoot } = require('test-renderer') as { createRoot: () => { render: (el: ReactElement) => void; unmount: () => void } };

const mockRefresh = jest.fn<Promise<boolean>, []>();
let mockStatus = 'ready';

jest.mock('@/store/useLiveDailyStore', () => ({ useLiveDaily: { getState: () => ({ refresh: mockRefresh }) } }));
jest.mock('@/store/useSessionStore', () => ({
  useSession: (pick: (s: { status: string; start: () => void }) => unknown) => pick({ status: mockStatus, start: () => {} }),
}));

let seen: ReturnType<typeof useStoredDaily>;
const keep = (state: typeof seen) => {
  seen = state;
};
function Probe({ missing }: { missing: boolean }) {
  keep(useStoredDaily(missing));
  return null;
}

let root: ReturnType<typeof createRoot>;
const open = (missing = true) =>
  act(async () => {
    root = createRoot();
    root.render(createElement(Probe, { missing }));
  });

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  jest.clearAllMocks();
  mockStatus = 'ready';
});
afterEach(() => act(async () => root.unmount()));

it('waits for the session before asking', async () => {
  mockStatus = 'signingIn';
  await open();
  expect(mockRefresh).not.toHaveBeenCalled();
  expect(seen.waiting).toBe(true);
});

it('stops waiting once the server has answered', async () => {
  mockRefresh.mockResolvedValue(true);
  await open();
  expect(seen).toMatchObject({ waiting: false, failed: false });
});

it('keeps the page and offers a retry when the server cannot be read', async () => {
  mockRefresh.mockResolvedValueOnce(false).mockResolvedValue(true);
  await open();
  expect(seen).toMatchObject({ waiting: true, failed: true });
  await act(async () => seen.retry());
  expect(seen).toMatchObject({ waiting: false, failed: false });
});

it('asks nothing when the result is already there', async () => {
  await open(false);
  expect(mockRefresh).not.toHaveBeenCalled();
  expect(seen.waiting).toBe(false);
});
