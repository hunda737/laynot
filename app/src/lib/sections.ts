/**
 * The parts of the app an admin can hide from the portal. Must match `appsection.All` in the backend. A section
 * the server doesn't mention is shown.
 */
export const SECTIONS = ['daily', 'categories', 'games', 'duels', 'live', 'street', 'leaderboard', 'ads'] as const;
export type SectionId = (typeof SECTIONS)[number];
export type SectionFlags = Record<SectionId, boolean>;

/** The first part of a screen's path, and the section it belongs to. */
const OWNER: Record<string, SectionId> = {
  daily: 'daily',
  topics: 'categories',
  flashcards: 'categories',
  review: 'categories',
  games: 'games',
  duel: 'duels',
  duels: 'duels',
  live: 'live',
  street: 'street',
  ranks: 'leaderboard',
  league: 'leaderboard',
  prizes: 'leaderboard',
};

/** The section a screen belongs to, or null for one that is always there (Home, Profile, Settings). */
export function sectionOfPath(path: string): SectionId | null {
  return OWNER[path.split('/')[1] ?? ''] ?? null;
}

/** The ids the server's answer hides. Anything odd in it hides nothing. */
export function hiddenSections(answer: unknown): SectionId[] {
  const flags = (answer as { sections?: Partial<Record<string, unknown>> } | null)?.sections;
  return SECTIONS.filter((id) => flags?.[id] === false);
}

export function sectionFlags(hidden: readonly SectionId[]): SectionFlags {
  return Object.fromEntries(SECTIONS.map((id) => [id, !hidden.includes(id)])) as SectionFlags;
}
