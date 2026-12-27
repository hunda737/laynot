import type { Tone } from '@/components/Badge';
import type { DuelStatus } from '@/api/types';

export const DUEL_STATUS: Record<DuelStatus, { label: string; tone: Tone }> = {
  open: { label: 'Open challenge', tone: 'blue' },
  waiting: { label: 'In progress', tone: 'amber' },
  finished: { label: 'Finished', tone: 'green' },
  expired: { label: 'Expired', tone: 'slate' },
  voided: { label: 'Voided', tone: 'red' },
};

export const STATUS_FILTERS: { value: DuelStatus | ''; label: string }[] = [
  { value: '', label: 'All statuses' },
  ...(Object.keys(DUEL_STATUS) as DuelStatus[]).map((value) => ({ value, label: DUEL_STATUS[value].label })),
];

export const MARK_LABEL = { correct: 'Right', wrong: 'Wrong', timeout: 'Timed out' } as const;
