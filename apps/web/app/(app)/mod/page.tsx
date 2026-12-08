'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, isMod, Role, timeAgo } from '@/lib/api';
import { useSession } from '@/components/Session';
import { Empty, RoleBadge, Toast } from '@/components/ui';

interface Who { id: string; handle: string; bannedUntil: string | null }
interface Flag {
  id: string; reason: string; status: string; createdAt: string; reporter: { handle: string } | null;
  post: { id: string; title: string; contentMd: string; status: string; toxicity: number; author: Who } | null;
  comment: { id: string; postId: string; contentMd: string; removed: boolean; toxicity: number; author: Who } | null;
  message: { id: string; roomId: string; text: string | null; removed: boolean; author: Who } | null;
}
interface U { id: string; name: string; handle: string; email: string; role: Role; karma: number; bannedUntil: string | null; createdAt: string }
interface Hook { id: string; url: string; events: string[]; secret: string; createdAt: string; deliveries: { id: string; event: string; status: number | null; ok: boolean; error: string | null; createdAt: string }[] }
interface Log { id: string; actor: string; action: string; targetId: string; note: string | null; createdAt: string }

const TABS = ['Queue', 'Users', 'Log', 'Webhooks', 'Jobs'] as const;
type Tab = (typeof TABS)[number];

export default function ModPage() {
  const router = useRouter();
  const { me, loading } = useSession();
  const [tab, setTab] = useState<Tab>('Queue');
  const [stats, setStats] = useState<{ pending: number; users: number; posts: number; banned: number } | null>(null);
  const [toast, setToast] = useState('');
  const admin = me?.role === 'ADMIN';

  useEffect(() => { if (!loading && !isMod(me?.role)) router.replace('/'); }, [loading, me, router]);
  const loadStats = useCallback(() => api('/moderation/stats').then(setStats).catch(() => undefined), []);
  useEffect(() => { if (isMod(me?.role)) loadStats(); }, [me, loadStats]);
  if (!isMod(me?.role)) return null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="text-2xl font-bold">Moderation</h1><p className="text-sm text-slate-500">Review reports and auto-flagged content, manage members{admin ? ', webhooks and jobs' : ''}.</p></div>
        {stats && (
          <div className="flex gap-2 text-center text-xs">
            {([['Pending', stats.pending, 'text-amber-600'], ['Members', stats.users, ''], ['Posts', stats.posts, ''], ['Banned', stats.banned, 'text-rose-600']] as const).map(([l, v, c]) => (
              <div key={l} className="card px-4 py-2"><div className={`text-lg font-bold ${c}`}>{v}</div><div className="text-slate-500">{l}</div></div>
            ))}
          </div>
        )}
      </div>
      <div className="flex gap-1 border-b border-slate-200">
        {TABS.filter((t) => admin || (t !== 'Webhooks' && t !== 'Jobs')).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`-mb-px border-b-2 px-4 py-2 text-sm ${tab === t ? 'border-brand-600 font-semibold text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>{t}{t === 'Queue' && stats?.pending ? ` (${stats.pending})` : ''}</button>
        ))}
      </div>
      {tab === 'Queue' && <Queue onChange={loadStats} notify={setToast} />}
      {tab === 'Users' && <Users admin={admin} meId={me!.id} notify={setToast} onChange={loadStats} />}
      {tab === 'Log' && <ModLog />}
      {tab === 'Webhooks' && admin && <Webhooks notify={setToast} />}
      {tab === 'Jobs' && admin && <Jobs notify={setToast} />}
      {toast && <Toast msg={toast} onDone={() => setToast('')} />}
    </div>
  );
}

function Queue({ onChange, notify }: { onChange: () => void; notify: (m: string) => void }) {
  const [status, setStatus] = useState<'PENDING' | 'APPROVED' | 'REJECTED'>('PENDING');
  const [flags, setFlags] = useState<Flag[] | null>(null);
  const load = useCallback(() => api<Flag[]>(`/moderation/queue?status=${status}`).then(setFlags), [status]);
  useEffect(() => { setFlags(null); load(); }, [load]);

  async function resolve(id: string, s: 'APPROVED' | 'REJECTED') {
    await api(`/moderation/resolve/${id}`, { body: { status: s } });
    notify(s === 'APPROVED' ? 'Content removed' : 'Report dismissed: content is visible');
    load();
    onChange();
  }
  async function ban(who: Who, days: number) {
    try { await api(`/moderation/users/${who.id}/ban`, { body: { days, note: 'from mod queue' } }); notify(`@${who.handle} banned for ${days}d`); load(); onChange(); }
    catch (e) { notify((e as Error).message); }
  }

  return (
    <div>
      <div className="mb-3 flex gap-1 text-sm">
        {(['PENDING', 'APPROVED', 'REJECTED'] as const).map((s) => <button key={s} onClick={() => setStatus(s)} className={`chip px-3 py-1 ${status === s ? 'bg-slate-800 text-white' : 'bg-slate-100 text-slate-600'}`}>{s === 'PENDING' ? 'Pending' : s === 'APPROVED' ? 'Removed' : 'Dismissed'}</button>)}
      </div>
      {!flags ? <div className="card h-24 animate-pulse bg-slate-100" /> : !flags.length ? <Empty>{status === 'PENDING' ? 'All clear: nothing waiting for review 🎉' : 'Nothing here.'}</Empty> : (
        <div className="space-y-3">
          {flags.map((f) => {
            const kind = f.post ? 'Post' : f.comment ? 'Comment' : 'Chat message';
            const body = f.post ? `**${f.post.title}**\n\n${f.post.contentMd}` : f.comment?.contentMd ?? f.message?.text ?? '';
            const author = f.post?.author ?? f.comment?.author ?? f.message?.author;
            const link = f.post ? `/post/${f.post.id}` : f.comment ? `/post/${f.comment.postId}#c-${f.comment.id}` : f.message ? `/chat?room=${f.message.roomId}` : '#';
            const tox = f.post?.toxicity ?? f.comment?.toxicity;
            const banned = author?.bannedUntil && new Date(author.bannedUntil) > new Date();
            return (
              <div key={f.id} className="card p-4">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span className="chip bg-slate-100 text-slate-700">{kind}</span>
                  {f.reporter ? <span>reported by @{f.reporter.handle}</span> : <span className="chip bg-violet-100 text-violet-700">🤖 auto-flagged</span>}
                  {tox !== undefined && tox > 0 && <span className={`chip ${tox >= 0.8 ? 'bg-rose-100 text-rose-700' : 'bg-amber-100 text-amber-700'}`}>toxicity {Math.round(tox * 100)}%</span>}
                  {f.post?.status === 'PENDING' && <span className="chip bg-amber-100 text-amber-800">held, not public</span>}
                  <span>· {timeAgo(f.createdAt)}</span>
                  <Link href={link} className="ml-auto text-brand-600 hover:underline">open ↗</Link>
                </div>
                <div className="mt-2 text-sm"><span className="font-medium">Reason:</span> {f.reason}</div>
                <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-3 font-sans text-sm text-slate-700">{body.slice(0, 1200)}</pre>
                <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
                  <span className="text-xs text-slate-500">by <Link className="font-medium hover:underline" href={`/u/${author?.handle}`}>@{author?.handle}</Link>{banned && <span className="text-rose-600"> (banned)</span>}</span>
                  {status === 'PENDING' && (
                    <span className="ml-auto flex flex-wrap gap-2">
                      <button className="btn-outline py-1" onClick={() => resolve(f.id, 'REJECTED')}>✓ Keep{f.post?.status === 'PENDING' ? ' & publish' : ''}</button>
                      <button className="btn py-1 bg-rose-600 text-white hover:bg-rose-700" onClick={() => resolve(f.id, 'APPROVED')}>✕ Remove</button>
                      {author && !banned && <button className="btn-ghost py-1 text-rose-600" onClick={() => ban(author, 7)}>Ban 7d</button>}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Users({ admin, meId, notify, onChange }: { admin: boolean; meId: string; notify: (m: string) => void; onChange: () => void }) {
  const [users, setUsers] = useState<U[]>([]);
  const [q, setQ] = useState('');
  const load = useCallback(() => api<U[]>('/moderation/users').then(setUsers), []);
  useEffect(() => { load(); }, [load]);
  async function act(fn: () => Promise<unknown>, msg: string) {
    try { await fn(); notify(msg); load(); onChange(); } catch (e) { notify((e as Error).message); }
  }
  const shown = users.filter((u) => !q || `${u.name} ${u.handle} ${u.email}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="card overflow-hidden">
      <div className="border-b border-slate-100 p-3"><input className="input max-w-xs" placeholder="Filter members" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500"><tr><th className="px-4 py-2">Member</th><th className="px-4 py-2">Role</th><th className="px-4 py-2">Karma</th><th className="px-4 py-2">Status</th><th className="px-4 py-2 text-right">Actions</th></tr></thead>
        <tbody>
          {shown.map((u) => {
            const banned = u.bannedUntil && new Date(u.bannedUntil) > new Date();
            return (
              <tr key={u.id} className="border-t border-slate-100">
                <td className="px-4 py-2"><Link href={`/u/${u.handle}`} className="font-medium hover:underline">{u.name}</Link><div className="text-xs text-slate-500">@{u.handle} · {u.email}</div></td>
                <td className="px-4 py-2">
                  {admin && u.id !== meId ? (
                    <select className="input w-auto py-1 text-xs" value={u.role} onChange={(e) => act(() => api(`/moderation/users/${u.id}/role`, { method: 'PATCH', body: { role: e.target.value } }), `@${u.handle} is now ${e.target.value}`)}>
                      {(['MEMBER', 'MOD', 'ADMIN'] as const).map((r) => <option key={r}>{r}</option>)}
                    </select>
                  ) : u.role === 'MEMBER' ? <span className="text-xs text-slate-500">Member</span> : <RoleBadge role={u.role} />}
                </td>
                <td className="px-4 py-2">{u.karma}</td>
                <td className="px-4 py-2 text-xs">{banned ? <span className="text-rose-600">banned until {new Date(u.bannedUntil!).toLocaleDateString()}</span> : <span className="text-emerald-600">active</span>}</td>
                <td className="px-4 py-2 text-right">
                  {u.role !== 'ADMIN' && u.id !== meId && (banned
                    ? <button className="btn-ghost py-1 text-xs" onClick={() => act(() => api(`/moderation/users/${u.id}/ban`, { body: { days: 0 } }), 'Ban lifted')}>Unban</button>
                    : <span className="inline-flex gap-1">{[1, 7, 30].map((d) => <button key={d} className="btn-ghost px-2 py-1 text-xs text-rose-600" onClick={() => act(() => api(`/moderation/users/${u.id}/ban`, { body: { days: d } }), `Banned ${d}d`)}>{d}d</button>)}</span>)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ModLog() {
  const [rows, setRows] = useState<Log[] | null>(null);
  useEffect(() => { api<Log[]>('/moderation/log').then(setRows); }, []);
  if (!rows) return <div className="card h-24 animate-pulse bg-slate-100" />;
  if (!rows.length) return <Empty>No moderator actions yet.</Empty>;
  return (
    <ul className="card divide-y divide-slate-100 text-sm">
      {rows.map((r) => <li key={r.id} className="flex items-center gap-3 px-4 py-2.5"><span className="chip bg-slate-100 text-slate-700">{r.action}</span><span>@{r.actor}</span><span className="truncate text-slate-500">{r.note ?? r.targetId}</span><span className="ml-auto shrink-0 text-xs text-slate-400">{timeAgo(r.createdAt)}</span></li>)}
    </ul>
  );
}

function Webhooks({ notify }: { notify: (m: string) => void }) {
  const [hooks, setHooks] = useState<Hook[]>([]);
  const [events, setEvents] = useState<string[]>([]);
  const [f, setF] = useState<{ url: string; events: string[] }>({ url: '', events: [] });
  const load = useCallback(() => api<Hook[]>('/webhooks').then(setHooks), []);
  useEffect(() => { load(); api<string[]>('/webhooks/events').then((e) => { setEvents(e); setF((v) => ({ ...v, events: e })); }); }, [load]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    try { await api('/webhooks', { body: f }); setF({ url: '', events }); notify('Webhook registered'); load(); } catch (err) { notify((err as Error).message); }
  }
  async function test(id: string) {
    const d = await api<{ ok: boolean; status: number | null; error: string | null } | null>(`/webhooks/${id}/test`, { method: 'POST' });
    notify(d?.ok ? `Ping delivered (HTTP ${d.status})` : `Ping failed: ${d?.error ?? `HTTP ${d?.status}`}`);
    load();
  }
  return (
    <div className="space-y-4">
      <form onSubmit={add} className="card space-y-3 p-4">
        <div className="text-sm font-semibold">Register a webhook</div>
        <input className="input" type="url" required placeholder="https://example.com/hooks/agora" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} />
        <div className="flex flex-wrap gap-3 text-sm">
          {events.map((ev) => <label key={ev} className="flex items-center gap-1.5"><input type="checkbox" checked={f.events.includes(ev)} onChange={(e) => setF({ ...f, events: e.target.checked ? [...f.events, ev] : f.events.filter((x) => x !== ev) })} />{ev}</label>)}
          <button className="btn-primary ml-auto" disabled={!f.events.length}>Add</button>
        </div>
        <p className="text-xs text-slate-500">Each delivery is POSTed as JSON with header <code>X-Agora-Signature: sha256=&lt;HMAC of the body with the secret&gt;</code> and retried up to 4 times with backoff.</p>
      </form>
      {!hooks.length ? <Empty>No webhooks yet.</Empty> : hooks.map((h) => (
        <div key={h.id} className="card p-4 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <code className="font-semibold">{h.url}</code>
            {h.events.map((e) => <span key={e} className="chip bg-brand-50 text-brand-700">{e}</span>)}
            <span className="ml-auto flex gap-1">
              <button className="btn-outline py-1 text-xs" onClick={() => test(h.id)}>Send test</button>
              <button className="btn-danger py-1 text-xs" onClick={async () => { if (confirm('Delete webhook?')) { await api(`/webhooks/${h.id}`, { method: 'DELETE' }); load(); } }}>Delete</button>
            </span>
          </div>
          <div className="mt-2 text-xs text-slate-500">Secret: <code className="select-all">{h.secret}</code></div>
          {h.deliveries.length > 0 && (
            <ul className="mt-2 space-y-0.5 text-xs">
              {h.deliveries.map((d) => <li key={d.id} className="flex gap-2"><span className={d.ok ? 'text-emerald-600' : 'text-rose-600'}>{d.ok ? '✓' : '✕'}</span><span>{d.event}</span><span className="text-slate-500">{d.status ?? d.error}</span><span className="ml-auto text-slate-400">{timeAgo(d.createdAt)}</span></li>)}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}

function Jobs({ notify }: { notify: (m: string) => void }) {
  const [busy, setBusy] = useState('');
  async function run(path: string, label: string) {
    setBusy(path);
    try { const r = await api(`/jobs/${path}`, { method: 'POST' }); notify(`${label}: ${JSON.stringify(r)}`); } catch (e) { notify((e as Error).message); } finally { setBusy(''); }
  }
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="card p-4">
        <div className="font-semibold">📰 Daily digest</div>
        <p className="mt-1 text-sm text-slate-500">Runs every day at 09:00 through BullMQ and notifies active members about yesterday's top posts. Trigger it now to try it.</p>
        <button className="btn-primary mt-3" disabled={!!busy} onClick={() => run('digest', 'Digest')}>{busy === 'digest' ? 'Running…' : 'Send digest now'}</button>
      </div>
      <div className="card p-4">
        <div className="font-semibold">🔍 Search index</div>
        <p className="mt-1 text-sm text-slate-500">Posts sync to Meilisearch as they're written. Rebuild the whole index if it ever drifts.</p>
        <button className="btn-outline mt-3" disabled={!!busy} onClick={() => run('reindex', 'Reindex')}>{busy === 'reindex' ? 'Indexing…' : 'Rebuild index'}</button>
      </div>
    </div>
  );
}
