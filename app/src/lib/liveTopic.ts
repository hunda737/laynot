import type { RoomChoice, RoomOptions, RoomTopic } from '@/services/api';

/** The pools a topic names, once each. */
export function topicPools(topic: RoomTopic): number[] {
  return [...new Set([...(topic.poolId ? [topic.poolId] : []), ...(topic.poolIds ?? [])])];
}

/** The pools a new room would play: the ones chosen, else the active one unless a category was chosen. */
export function playedPools(topic: RoomTopic, active: number | undefined): number[] {
  const chosen = topicPools(topic);
  return chosen.length > 0 || topic.category || active === undefined ? chosen : [active];
}

/** Add a pool to the choice, or take it out. With none left, or only the active one, the choice is the default. */
export function togglePool(topic: RoomTopic, id: number, active: number | undefined): RoomTopic {
  const now = playedPools(topic, active);
  const next = now.includes(id) ? now.filter((p) => p !== id) : [...now, id];
  if (next.length === 0 || (next.length === 1 && next[0] === active)) return {};
  // One pool goes as `poolId`, which every server knows.
  return next.length === 1 ? { poolId: next[0] } : { poolIds: next };
}

/** What "Play again" asks for: the same size, number of questions and topic. Undefined when the player can't choose. */
export function againChoice(options: RoomOptions, last: { maxPlayers: number; total: number; topic?: RoomTopic }): RoomChoice | undefined {
  if (!options.canChoose) return undefined;
  return {
    ...last.topic,
    maxPlayers: Math.min(last.maxPlayers, options.maxPlayers),
    ...(options.maxQuestions ? { questions: last.total } : {}),
  };
}
