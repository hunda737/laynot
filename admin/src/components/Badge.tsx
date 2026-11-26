import type { ReactNode } from 'react';
import type { Difficulty, QuestionStatus, Role, UserStatus } from '@/api/types';

export type Tone = 'slate' | 'green' | 'amber' | 'red' | 'blue' | 'indigo' | 'purple';

const TONES: Record<Tone, string> = {
  slate: 'bg-slate-100 text-slate-700 ring-slate-200',
  green: 'bg-green-50 text-green-800 ring-green-200',
  amber: 'bg-amber-50 text-amber-800 ring-amber-200',
  red: 'bg-red-50 text-red-800 ring-red-200',
  blue: 'bg-blue-50 text-blue-800 ring-blue-200',
  indigo: 'bg-indigo-50 text-indigo-800 ring-indigo-200',
  purple: 'bg-purple-50 text-purple-800 ring-purple-200',
};

export function Badge({ tone = 'slate', children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span title={title} className={`inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${TONES[tone]}`}>
      {children}
    </span>
  );
}

const STATUS: Record<QuestionStatus, { label: string; tone: Tone }> = {
  draft: { label: 'Draft', tone: 'slate' },
  in_review: { label: 'In review', tone: 'amber' },
  published: { label: 'Published', tone: 'green' },
  retired: { label: 'Retired', tone: 'red' },
};

export const STATUS_LABEL: Record<QuestionStatus, string> = {
  draft: 'Draft',
  in_review: 'In review',
  published: 'Published',
  retired: 'Retired',
};

export function StatusBadge({ status }: { status: QuestionStatus }) {
  const s = STATUS[status];
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

const DIFFICULTY: Record<Difficulty, Tone> = { easy: 'green', medium: 'amber', hard: 'red' };

export function DifficultyBadge({ difficulty }: { difficulty: Difficulty }) {
  return <Badge tone={DIFFICULTY[difficulty]}>{difficulty}</Badge>;
}

const ROLE: Record<Role, Tone> = { player: 'slate', editor: 'blue', admin: 'purple' };

export function RoleBadge({ role }: { role: Role }) {
  return <Badge tone={ROLE[role]}>{role}</Badge>;
}

export function UserStatusBadge({ status }: { status: UserStatus }) {
  return <Badge tone={status === 'active' ? 'green' : status === 'banned' ? 'red' : 'slate'}>{status}</Badge>;
}
