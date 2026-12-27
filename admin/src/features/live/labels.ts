import type { RoomPhase } from '@/api/types';
import type { Tone } from '@/components/Badge';

export const ROOM_PHASE: Record<RoomPhase, { label: string; tone: Tone }> = {
  lobby: { label: 'In the lobby', tone: 'blue' },
  question: { label: 'Question', tone: 'amber' },
  reveal: { label: 'Showing answer', tone: 'amber' },
  standings: { label: 'Standings', tone: 'amber' },
  final: { label: 'Finished', tone: 'green' },
};

/** "Question 3 of 7" while playing, the phase label otherwise. */
export function progressLabel(room: { phase: RoomPhase; index: number; total: number }): string {
  if (room.phase === 'lobby') return ROOM_PHASE.lobby.label;
  if (room.phase === 'final') return ROOM_PHASE.final.label;
  return `Question ${room.index + 1} of ${room.total}`;
}
