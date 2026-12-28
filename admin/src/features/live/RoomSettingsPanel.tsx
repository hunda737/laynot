import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getRoomSettings, putRoomSettings } from '@/api/livePools';
import type { LiveRoomSettings } from '@/api/types';
import { useCurrentUser } from '@/auth/AuthProvider';
import { Button } from '@/components/Button';
import { Input, Select } from '@/components/fields';
import { useToast } from '@/components/Toast';
import { friendlyMessage } from '@/lib/errors';

const WHO: Record<LiveRoomSettings['creators'], string> = { admins: 'Only admins', everyone: 'Every player' };

/** Who can open a live room, how large it may be and how many questions it plays. Admins change it; editors see it. */
export function RoomSettingsPanel() {
  const me = useCurrentUser();
  const qc = useQueryClient();
  const toast = useToast();
  const settings = useQuery({ queryKey: ['room-settings'], queryFn: getRoomSettings });
  const [draft, setDraft] = useState<{ creators: LiveRoomSettings['creators']; size: string; questions: string } | null>(null); // null: show what is saved

  const save = useMutation({
    mutationFn: putRoomSettings,
    onSuccess: () => {
      toast.success('Live room settings saved');
      setDraft(null);
      void qc.invalidateQueries({ queryKey: ['room-settings'] });
    },
    onError: (err) => toast.error(friendlyMessage(err)),
  });

  const s = settings.data;
  if (!s) return null; // a server without these settings still lists its rooms
  const shown = draft ?? { creators: s.creators, size: String(s.maxPlayers), questions: String(s.questions) };
  const n = Number(shown.size);
  const sizeOk = Number.isInteger(n) && n >= s.minPlayers && n <= s.maxAllowed;
  const questions = Number(shown.questions);
  const questionsOk = Number.isInteger(questions) && questions >= s.minQuestions && questions <= s.maxQuestions;
  const changed = sizeOk && questionsOk && (n !== s.maxPlayers || questions !== s.questions || shown.creators !== s.creators);

  return (
    <section aria-label="Live room settings" className="mb-5 rounded-lg border border-slate-200 bg-white p-4">
      {me.role === 'admin' ? (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (changed) save.mutate({ creators: shown.creators, maxPlayers: n, questions });
          }}
        >
          <div className="w-48">
            <Select label="Who can create rooms" value={shown.creators} onChange={(e) => setDraft({ ...shown, creators: e.target.value as LiveRoomSettings['creators'] })}>
              <option value="admins">{WHO.admins}</option>
              <option value="everyone">{WHO.everyone}</option>
            </Select>
          </div>
          <div className="w-40">
            <Input
              label="Largest room"
              type="number"
              min={s.minPlayers}
              max={s.maxAllowed}
              value={shown.size}
              error={!sizeOk ? `Between ${s.minPlayers} and ${s.maxAllowed}` : undefined}
              onChange={(e) => setDraft({ ...shown, size: e.target.value })}
            />
          </div>
          <div className="w-40">
            <Input
              label="Questions per game"
              type="number"
              min={s.minQuestions}
              max={s.maxQuestions}
              value={shown.questions}
              error={!questionsOk ? `Between ${s.minQuestions} and ${s.maxQuestions}` : undefined}
              onChange={(e) => setDraft({ ...shown, questions: e.target.value })}
            />
          </div>
          <Button type="submit" variant="primary" disabled={!changed} loading={save.isPending}>
            Save
          </Button>
          <p className="max-w-md pb-2 text-xs text-slate-500">
            Rooms are opened in the app. Admins choose each room's size and topic there; if every player can create rooms, theirs use this size and the active pool. Every new room has this many questions. Open rooms don't change.
          </p>
        </form>
      ) : (
        <p className="text-sm text-slate-700">
          {s.creators === 'admins' ? 'Only admins' : 'Every player'} can create rooms, with up to <strong>{s.maxPlayers}</strong> players and <strong>{s.questions}</strong> questions a game. An admin can change that.
        </p>
      )}
    </section>
  );
}
