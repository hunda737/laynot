import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { createSponsor, listSponsors, updateSponsor } from '@/api/sponsors';
import type { Sponsor, SponsorInput } from '@/api/types';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { DataTable } from '@/components/DataTable';
import type { Column } from '@/components/DataTable';
import { Dialog } from '@/components/Dialog';
import { EmptyState, ErrorBanner, PageHeader } from '@/components/feedback';
import { Input, Textarea } from '@/components/fields';
import { useToast } from '@/components/Toast';
import { friendlyMessage } from '@/lib/errors';

interface FormState {
  name: string;
  taglineEn: string;
  taglineAm: string;
  color: string;
  logoUrl: string;
  linkUrl: string;
  phones: string;
  active: boolean;
}

const BLANK: FormState = { name: '', taglineEn: '', taglineAm: '', color: '#4F46E5', logoUrl: '', linkUrl: '', phones: '', active: true };

const fromSponsor = (s: Sponsor): FormState => ({
  name: s.name,
  taglineEn: s.tagline.en,
  taglineAm: s.tagline.am,
  color: s.color,
  logoUrl: s.logoUrl,
  linkUrl: s.linkUrl,
  phones: s.phones.join('\n'),
  active: s.active,
});

const toInput = (f: FormState): SponsorInput => ({
  name: f.name,
  tagline: { en: f.taglineEn, am: f.taglineAm },
  color: f.color,
  logoUrl: f.logoUrl,
  linkUrl: f.linkUrl,
  phones: f.phones
    .split('\n')
    .map((p) => p.trim())
    .filter(Boolean),
  active: f.active,
});

/** `editing` is the sponsor being changed, or null for a new one. The server checks every field; its message is shown as it is. */
function SponsorDialog({ editing, onClose }: { editing: Sponsor | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [form, setForm] = useState<FormState>(editing ? fromSponsor(editing) : BLANK);
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm((f) => ({ ...f, [k]: v }));

  const save = useMutation({
    mutationFn: () => (editing ? updateSponsor(editing.id, toInput(form)) : createSponsor(toInput(form))),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['sponsors'] });
      toast.success(editing ? 'Saved the sponsor.' : 'Added the sponsor.');
      onClose();
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    save.mutate();
  }

  return (
    <Dialog
      open
      wide
      title={editing ? `Edit ${editing.name}` : 'New sponsor'}
      dismissible={!save.isPending}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" form="sponsor-form" variant="primary" loading={save.isPending} disabled={!form.name.trim()}>
            {editing ? 'Save' : 'Add sponsor'}
          </Button>
        </>
      }
    >
      <form id="sponsor-form" onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <Input label="Name" value={form.name} maxLength={80} data-autofocus onChange={(e) => set('name', e.target.value)} />
        </div>
        <Input label="Tagline (English)" value={form.taglineEn} maxLength={160} onChange={(e) => set('taglineEn', e.target.value)} />
        <Input label="Tagline (አማርኛ)" value={form.taglineAm} maxLength={160} onChange={(e) => set('taglineAm', e.target.value)} />
        <Input label="Colour" hint="Like #B5386A" value={form.color} maxLength={7} onChange={(e) => set('color', e.target.value)} />
        <Input label="Link" hint="Where tapping the sponsor goes" placeholder="https://" value={form.linkUrl} onChange={(e) => set('linkUrl', e.target.value)} />
        <div className="sm:col-span-2">
          <Input label="Logo address" placeholder="https://" value={form.logoUrl} onChange={(e) => set('logoUrl', e.target.value)} />
        </div>
        <div className="sm:col-span-2">
          <Textarea
            label="Phone numbers"
            hint="One per line, at most 5. Players can tap to call"
            rows={3}
            value={form.phones}
            onChange={(e) => set('phones', e.target.value)}
          />
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-700 sm:col-span-2">
          <input type="checkbox" checked={form.active} onChange={(e) => set('active', e.target.checked)} />
          Active: takes part in the weekly rotation
        </label>
        {save.isError && (
          <p role="alert" className="text-sm text-red-600 sm:col-span-2">
            {friendlyMessage(save.error)}
          </p>
        )}
      </form>
    </Dialog>
  );
}

/** The companies that fund the weekly prizes. They are never deleted, only made inactive, because settled weeks point at them. */
export function SponsorsPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const list = useQuery({ queryKey: ['sponsors'], queryFn: listSponsors });
  const [dialog, setDialog] = useState<{ editing: Sponsor | null } | null>(null);

  const toggle = useMutation({
    mutationFn: (s: Sponsor) => updateSponsor(s.id, { active: !s.active }),
    onSuccess: (s) => {
      void qc.invalidateQueries({ queryKey: ['sponsors'] });
      toast.success(s.active ? `${s.name} is active again.` : `${s.name} is now inactive.`);
    },
    onError: (err) => {
      toast.error(friendlyMessage(err));
      void qc.invalidateQueries({ queryKey: ['sponsors'] });
    },
  });

  const columns: Column<Sponsor>[] = [
    {
      key: 'name',
      header: 'Sponsor',
      cell: (s) => (
        <span className="flex items-center gap-2 font-medium text-slate-900">
          <span aria-hidden className="inline-block h-3 w-3 shrink-0 rounded-full border border-slate-200" style={{ backgroundColor: s.color }} />
          {s.name}
        </span>
      ),
    },
    { key: 'tagline', header: 'Tagline', cell: (s) => s.tagline.en || <span className="text-slate-400">—</span> },
    { key: 'phones', header: 'Phones', className: 'tabular-nums', cell: (s) => (s.phones.length ? s.phones.join(', ') : <span className="text-slate-400">—</span>) },
    { key: 'active', header: 'Status', cell: (s) => <Badge tone={s.active ? 'green' : 'slate'}>{s.active ? 'Active' : 'Inactive'}</Badge> },
    {
      key: 'actions',
      header: '',
      cell: (s) => (
        <span className="flex justify-end gap-2 max-md:flex-wrap max-md:justify-start">
          <Button size="sm" aria-label={`Edit ${s.name}`} onClick={() => setDialog({ editing: s })}>
            Edit
          </Button>
          <Button
            size="sm"
            variant={s.active ? 'danger' : 'secondary'}
            aria-label={`${s.active ? 'Deactivate' : 'Activate'} ${s.name}`}
            loading={toggle.isPending && toggle.variables?.id === s.id}
            onClick={() => toggle.mutate(s)}
          >
            {s.active ? 'Deactivate' : 'Activate'}
          </Button>
        </span>
      ),
    },
  ];

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="Sponsors"
        subtitle="Each week's prizes are funded by one sponsor. Active sponsors take turns unless an admin picks one for a week."
      >
        <Button variant="primary" onClick={() => setDialog({ editing: null })}>
          New sponsor
        </Button>
      </PageHeader>

      {list.isError ? (
        <ErrorBanner error={list.error} onRetry={() => void list.refetch()} title="Couldn't load the sponsors" />
      ) : (
        <DataTable
          caption="Sponsors"
          columns={columns}
          rows={list.data?.sponsors}
          loading={list.isPending}
          rowKey={(s) => s.id}
          empty={<EmptyState title="No sponsors yet">Add one so weekly prizes have someone behind them.</EmptyState>}
        />
      )}

      {dialog && <SponsorDialog key={dialog.editing?.id ?? 'new'} editing={dialog.editing} onClose={() => setDialog(null)} />}
    </div>
  );
}
