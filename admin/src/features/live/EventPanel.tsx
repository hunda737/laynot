import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import { getEvent, setEvent } from '@/api/rooms';
import type { AdminRoom, LiveEvent } from '@/api/types';
import { useCurrentUser } from '@/auth/AuthProvider';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
import { Notice } from '@/components/feedback';
import { Input } from '@/components/fields';
import { useToast } from '@/components/Toast';
import { friendlyMessage } from '@/lib/errors';
import { personLabel } from '@/lib/format';

/** The room can change by itself, when the host plays again, so this reloads with the list of rooms. */
const EVENT_REFRESH_MS = 5000;
/** Large enough to print or to show in a video. */
const QR_PIXELS = 1024;

/** The event as it is now (undefined on a server without events), and the way to change it. */
export function useEventRoom() {
  const qc = useQueryClient();
  const toast = useToast();
  const query = useQuery({
    queryKey: ['event-room'],
    queryFn: getEvent,
    refetchInterval: (q) => (q.state.data ? EVENT_REFRESH_MS : false),
    staleTime: 0,
  });
  const change = useMutation({
    mutationFn: setEvent,
    onSuccess: (saved) => {
      qc.setQueryData(['event-room'], saved);
      toast.success(saved.on ? 'The event link now opens this room' : 'Event ended');
    },
    onError: (err) => {
      toast.error(friendlyMessage(err));
      void qc.invalidateQueries({ queryKey: ['rooms'] }); // most likely the room has closed
    },
  });
  return { event: query.data, change };
}

interface Props {
  event: LiveEvent;
  rooms: AdminRoom[] | undefined;
  change: ReturnType<typeof useEventRoom>['change'];
}

/** The one link and QR code for live events, and the room they open now. Admins change it; editors see it. */
export function EventPanel({ event, rooms, change }: Props) {
  const me = useCurrentUser();
  const [ending, setEnding] = useState(false);
  const current = rooms?.find((r) => r.id === event.gameId);

  return (
    <section aria-label="Live event" className="mb-5 rounded-lg border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-sm font-semibold text-slate-900">Event link</h2>
        <Badge tone={event.on ? 'green' : 'slate'}>{event.on ? 'Event on' : 'No event'}</Badge>
        {event.on && me.role === 'admin' && (
          <Button size="sm" className="ml-auto" onClick={() => setEnding(true)}>
            End event
          </Button>
        )}
      </div>
      <p className="mt-2 text-sm text-slate-700">
        {current ? (
          <>
            The link opens room <strong className="font-mono tracking-widest">{current.code}</strong>, hosted by {personLabel(current.hostName, current.hostId)}, with {current.players} of {current.maxPlayers} players.
          </>
        ) : event.on ? (
          'No room is open for the event right now. Players who open the link wait, and go in when the next room is ready.'
        ) : (
          'The link never changes. Open a room in the app, then choose “Make event room” below to send players there.'
        )}
      </p>

      {event.link ? (
        <EventLink link={event.link} />
      ) : (
        <div className="mt-3">
          <Notice tone="warning" title="The link isn't set up yet">
            Set <code>TG_BOT</code> and <code>TG_APP</code> on the server and restart it. Then the link and its QR code appear here.
          </Notice>
        </div>
      )}

      <Dialog
        open={ending}
        onClose={() => setEnding(false)}
        title="End the event?"
        footer={
          <>
            <Button onClick={() => setEnding(false)}>Cancel</Button>
            <Button variant="danger" loading={change.isPending} onClick={() => change.mutate(null, { onSettled: () => setEnding(false) })}>
              End event
            </Button>
          </>
        }
      >
        <p>Players are no longer sent to the next game. A game that is running goes on. The link stays the same for your next event.</p>
      </Dialog>
    </section>
  );
}

/** Drawn here in the browser, so the link goes to no other service. */
function EventLink({ link }: { link: string }) {
  const toast = useToast();
  const qr = useQuery({
    queryKey: ['event-qr', link],
    queryFn: () => QRCode.toDataURL(link, { width: QR_PIXELS, margin: 4, errorCorrectionLevel: 'M' }),
    staleTime: Infinity,
  });

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      toast.success('Link copied');
    } catch {
      toast.error("Couldn't copy. Select the link and copy it.");
    }
  }

  return (
    <div className="mt-3 flex flex-wrap items-center gap-4">
      {qr.data && <img src={qr.data} alt="QR code for the event link" className="size-32 rounded border border-slate-200" />}
      <div className="min-w-64 flex-1 space-y-2">
        <Input label="Link for every event" value={link} readOnly onFocus={(e) => e.target.select()} />
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => void copy()}>
            Copy link
          </Button>
          {qr.data && (
            <a href={qr.data} download="laynot-live-event.png" className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-sm font-medium text-slate-800 hover:bg-slate-50 max-lg:inline-flex max-lg:min-h-11 max-lg:items-center">
              Download QR code
            </a>
          )}
          {qr.isError && <span className="text-xs text-red-600">Couldn't draw the QR code. The link still works.</span>}
        </div>
      </div>
    </div>
  );
}
