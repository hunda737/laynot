import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { cancelBroadcast, createBroadcast, listBroadcasts, uploadBroadcastImage } from '@/api/broadcasts';
import type { Broadcast, BroadcastAudience, BroadcastButton } from '@/api/types';
import { Badge } from '@/components/Badge';
import type { Tone } from '@/components/Badge';
import { Button } from '@/components/Button';
import { DataTable } from '@/components/DataTable';
import type { Column } from '@/components/DataTable';
import { DateTime } from '@/components/DateTime';
import { ConfirmDialog } from '@/components/Dialog';
import { EmptyState, ErrorBanner, PageHeader } from '@/components/feedback';
import { Input, Select, Textarea } from '@/components/fields';
import { useToast } from '@/components/Toast';
import { friendlyMessage } from '@/lib/errors';

// The same limits as the server, which checks them again.
const MAX_IMAGE = 5 * 1024 * 1024;
const MAX_TEXT = 4000;
const MAX_CAPTION = 1000;
const MAX_BUTTONS = 4;

const AUDIENCE: Record<BroadcastAudience, string> = { all: 'All players', en: 'English', am: 'አማርኛ' };
const STATUS: Record<Broadcast['status'], { label: string; tone: Tone }> = {
  queued: { label: 'Waiting', tone: 'slate' },
  sending: { label: 'Sending', tone: 'blue' },
  done: { label: 'Sent', tone: 'green' },
  cancelled: { label: 'Stopped', tone: 'amber' },
};

const players = (n: number) => `${n.toLocaleString('en')} player${n === 1 ? '' : 's'}`;
const isLink = (url: string) => /^https:\/\/[^\s/]+/.test(url.trim());

interface Picture {
  file: File;
  preview: string;
}

/** Roughly how Telegram shows it. */
function Preview({ title, body, picture, buttons }: { title: string; body: string; picture: Picture | null; buttons: BroadcastButton[] }) {
  const empty = !title.trim() && !body.trim() && !picture;
  return (
    <section aria-label="Preview" className="rounded-lg border border-slate-200 bg-slate-100 p-4">
      <h2 className="mb-3 text-sm font-medium text-slate-700">Preview</h2>
      <div className="max-w-sm">
        <div className="overflow-hidden rounded-xl bg-white shadow-sm">
          {picture && <img src={picture.preview} alt="Chosen picture" className="max-h-72 w-full object-cover" />}
          <div className="space-y-3 px-3 py-2 text-sm break-words whitespace-pre-wrap text-slate-900">
            {title.trim() && <p className="font-bold">{title.trim()}</p>}
            {body.trim() && <p>{body.trim()}</p>}
            {empty && <p className="text-slate-400">Your message appears here.</p>}
          </div>
        </div>
        {buttons.map((b, i) => (
          <div key={i} className="mt-1 rounded-lg bg-slate-300 px-3 py-2 text-center text-sm font-medium text-slate-900">
            {b.text.trim() || 'Button'}
            {b.kind === 'link' && ' ↗'}
          </div>
        ))}
      </div>
    </section>
  );
}

function ButtonsField({ value, onChange }: { value: BroadcastButton[]; onChange: (next: BroadcastButton[]) => void }) {
  const patch = (i: number, over: Partial<BroadcastButton>) => onChange(value.map((b, n) => (n === i ? { ...b, ...over } : b)));
  return (
    <fieldset className="space-y-3">
      <legend className="mb-1 text-sm font-medium text-slate-700">Buttons</legend>
      {value.map((b, i) => (
        <div key={i} className="grid items-start gap-2 rounded-md border border-slate-200 p-3 sm:grid-cols-[1fr_10rem_auto]">
          <Input label={`Button ${i + 1} text`} value={b.text} maxLength={40} onChange={(e) => patch(i, { text: e.target.value })} />
          <Select label={`Button ${i + 1} opens`} value={b.kind} onChange={(e) => patch(i, { kind: e.target.value as BroadcastButton['kind'] })}>
            <option value="play">The game</option>
            <option value="link">A link</option>
          </Select>
          <Button className="sm:mt-6" aria-label={`Remove button ${i + 1}`} onClick={() => onChange(value.filter((_, n) => n !== i))}>
            Remove
          </Button>
          {b.kind === 'link' && (
            <div className="sm:col-span-3">
              <Input
                label={`Button ${i + 1} link`}
                placeholder="https://"
                maxLength={500}
                value={b.url ?? ''}
                error={b.url && !isLink(b.url) ? 'The link must start with https://' : undefined}
                onChange={(e) => patch(i, { url: e.target.value })}
              />
            </div>
          )}
        </div>
      ))}
      {value.length < MAX_BUTTONS && (
        <Button size="sm" onClick={() => onChange([...value, value.length === 0 ? { text: '▶ Play', kind: 'play' } : { text: '', kind: 'link', url: '' }])}>
          Add a button
        </Button>
      )}
    </fieldset>
  );
}

function PictureField({ picture, onChange }: { picture: Picture | null; onChange: (next: Picture | null) => void }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  function choose(file: File | undefined) {
    if (!file) return;
    if (file.type !== 'image/jpeg' && file.type !== 'image/png') return setError('Choose a JPG or PNG picture.');
    if (file.size > MAX_IMAGE) return setError('That picture is larger than 5 MB.');
    setError(null);
    onChange({ file, preview: URL.createObjectURL(file) });
  }

  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium text-slate-700">
        Image
      </label>
      <div className="flex items-center gap-2">
        <input
          ref={input}
          id={id}
          type="file"
          accept="image/jpeg,image/png"
          onChange={(e) => choose(e.target.files?.[0])}
          className="block w-full text-sm text-slate-700 file:mr-3 file:rounded-md file:border file:border-slate-300 file:bg-white file:px-3 file:py-1.5 file:text-sm file:text-slate-800"
        />
        {picture && (
          <Button
            size="sm"
            onClick={() => {
              if (input.current) input.current.value = '';
              onChange(null);
            }}
          >
            Remove image
          </Button>
        )}
      </div>
      {error ? (
        <p role="alert" className="mt-1 text-xs text-red-600">
          {error}
        </p>
      ) : (
        <p className="mt-1 text-xs text-slate-500">Optional. JPG or PNG, at most 5 MB.</p>
      )}
    </div>
  );
}

/** Write a message, try it on yourself, then have the bot send it to players in their Telegram chats. */
export function BroadcastsPage() {
  const qc = useQueryClient();
  const toast = useToast();
  // Often while something is going out, slowly otherwise, so the bot's status stays honest.
  const list = useQuery({
    queryKey: ['broadcasts'],
    queryFn: listBroadcasts,
    refetchInterval: (q) => (q.state.data?.broadcasts.some((b) => b.status === 'queued' || b.status === 'sending') ? 3000 : 15000),
  });

  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [picture, setPicture] = useState<Picture | null>(null);
  const [buttons, setButtons] = useState<BroadcastButton[]>([]);
  const [audience, setAudience] = useState<BroadcastAudience>('all');
  const [confirming, setConfirming] = useState(false);
  const [formKey, setFormKey] = useState(0); // a new key empties the file input
  // The picture is uploaded once, for a test and the real thing alike.
  const uploaded = useRef<{ file: File; id: number } | null>(null);

  const preview = picture?.preview;
  useEffect(() => () => void (preview && URL.revokeObjectURL(preview)), [preview]);

  const send = useMutation({
    mutationFn: async (test: boolean) => {
      if (picture && uploaded.current?.file !== picture.file) {
        uploaded.current = { file: picture.file, id: (await uploadBroadcastImage(picture.file)).id };
      }
      return createBroadcast({
        title: title.trim(),
        body: body.trim(),
        imageId: picture ? (uploaded.current?.id ?? null) : null,
        buttons: buttons.map((b) => (b.kind === 'link' ? { text: b.text.trim(), kind: b.kind, url: (b.url ?? '').trim() } : { text: b.text.trim(), kind: b.kind })),
        audience,
        test,
      });
    },
    onSuccess: (_, test) => {
      setConfirming(false);
      if (test) return toast.success('Test on its way to your Telegram chat with the bot.');
      toast.success('The bot is sending it now.');
      setTitle('');
      setBody('');
      setPicture(null);
      setButtons([]);
      setAudience('all');
      setFormKey((k) => k + 1);
      uploaded.current = null;
      void qc.invalidateQueries({ queryKey: ['broadcasts'] });
    },
    onError: () => setConfirming(false),
  });

  const stop = useMutation({
    mutationFn: cancelBroadcast,
    onSuccess: () => toast.success('Stopped. Players who already got it keep it.'),
    onError: (err) => toast.error(friendlyMessage(err)),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['broadcasts'] }),
  });

  const bot = list.data?.bot;
  const reach = bot?.audience[audience] ?? 0;
  const length = title.trim().length + body.trim().length;
  const limit = picture ? MAX_CAPTION : MAX_TEXT;
  const buttonsOk = buttons.every((b) => b.text.trim() && (b.kind === 'play' || isLink(b.url ?? '')));
  const ready = length > 0 && length <= limit && buttonsOk && !!bot?.online && !send.isPending;

  const columns: Column<Broadcast>[] = [
    {
      key: 'message',
      header: 'Message',
      cell: (b) => (
        <div className="max-w-md">
          <p className="font-medium text-slate-900">{b.title || b.body.slice(0, 80)}</p>
          <p className="text-xs text-slate-500">
            {[b.hasImage && 'image', b.buttons.length > 0 && `${b.buttons.length} button${b.buttons.length === 1 ? '' : 's'}`, b.createdBy && `by ${b.createdBy}`]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
      ),
    },
    { key: 'audience', header: 'To', cell: (b) => AUDIENCE[b.audience] },
    { key: 'status', header: 'Status', cell: (b) => <Badge tone={STATUS[b.status].tone}>{STATUS[b.status].label}</Badge> },
    {
      key: 'result',
      header: 'Delivered',
      className: 'tabular-nums',
      cell: (b) => (
        <div>
          {b.sent} of {b.total}
          {(b.blocked > 0 || b.failed > 0) && (
            <p className="text-xs text-slate-500">{[b.blocked > 0 && `${b.blocked} blocked the bot`, b.failed > 0 && `${b.failed} failed`].filter(Boolean).join(', ')}</p>
          )}
        </div>
      ),
    },
    { key: 'date', header: 'Created', cell: (b) => <DateTime value={b.createdAt} /> },
    {
      key: 'actions',
      header: '',
      cell: (b) =>
        b.status === 'queued' || b.status === 'sending' ? (
          <Button size="sm" variant="danger" aria-label={`Stop ${b.title || 'this broadcast'}`} loading={stop.isPending && stop.variables === b.id} onClick={() => stop.mutate(b.id)}>
            Stop
          </Button>
        ) : null,
    },
  ];

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title="Broadcasts" subtitle="Send a message to players in their Telegram chat with the bot." />

      {bot && !bot.online && (
        <p role="status" className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          The bot is not running, so nothing can be sent right now.
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_24rem]">
        <form className="space-y-4" onSubmit={(e) => e.preventDefault()} aria-label="New broadcast">
          <Input label="Title" hint="Shown in bold" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
          <Textarea
            label="Description"
            rows={6}
            value={body}
            hint={`${length} of ${limit} characters${picture ? ' with an image' : ''}`}
            error={length > limit ? `Too long: ${length} of ${limit} characters${picture ? ' with an image' : ''}.` : undefined}
            onChange={(e) => setBody(e.target.value)}
          />
          <PictureField key={formKey} picture={picture} onChange={setPicture} />
          <ButtonsField value={buttons} onChange={setButtons} />
          <Select
            label="Send to"
            hint={bot ? `Reaches ${players(reach)}. It goes by the language each player chose in the bot.` : undefined}
            value={audience}
            onChange={(e) => setAudience(e.target.value as BroadcastAudience)}
          >
            <option value="all">All players</option>
            <option value="en">Players using English</option>
            <option value="am">Players using አማርኛ</option>
          </Select>
          {send.isError && (
            <p role="alert" className="text-sm text-red-600">
              {friendlyMessage(send.error)}
            </p>
          )}
          <div className="flex gap-2">
            <Button disabled={!ready} loading={send.isPending && send.variables === true} onClick={() => send.mutate(true)}>
              Send a test to me
            </Button>
            <Button variant="primary" disabled={!ready || reach === 0} onClick={() => setConfirming(true)}>
              Send…
            </Button>
          </div>
        </form>
        <Preview title={title} body={body} picture={picture} buttons={buttons} />
      </div>

      {list.isError && !list.data ? (
        <ErrorBanner error={list.error} onRetry={() => void list.refetch()} title="Couldn't load the broadcasts" />
      ) : (
        <DataTable
          caption="Sent broadcasts"
          columns={columns}
          rows={list.data?.broadcasts}
          loading={list.isPending}
          rowKey={(b) => b.id}
          empty={<EmptyState title="Nothing sent yet">Messages you send appear here with how many players got them.</EmptyState>}
        />
      )}

      <ConfirmDialog
        open={confirming}
        title={`Send to ${players(reach)}?`}
        message="It goes out right away and can't be taken back from players who got it."
        confirmLabel={`Send to ${players(reach)}`}
        loading={send.isPending}
        onConfirm={() => send.mutate(false)}
        onCancel={() => setConfirming(false)}
      />
    </div>
  );
}
