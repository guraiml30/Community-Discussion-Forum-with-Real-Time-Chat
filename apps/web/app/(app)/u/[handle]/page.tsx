'use client';
import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { api, isMod, PostCard, Role } from '@/lib/api';
import { useSession } from '@/components/Session';
import { PostRow } from '@/components/PostList';
import { Avatar, Empty, RoleBadge, Toast } from '@/components/ui';

interface Profile { id: string; name: string; handle: string; bio: string | null; avatarUrl: string | null; role: Role; karma: number; createdAt: string; bannedUntil: string | null; _count: { posts: number; comments: number } }

export default function ProfilePage() {
  const { handle } = useParams<{ handle: string }>();
  const router = useRouter();
  const { me, online, refresh } = useSession();
  const [u, setU] = useState<Profile | null>(null);
  const [posts, setPosts] = useState<PostCard[] | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ name: '', bio: '' });
  const [toast, setToast] = useState('');

  useEffect(() => {
    api<Profile>(`/users/${handle}`).then((p) => {
      setU(p);
      api<{ items: PostCard[] }>(`/posts?sort=new&author=${p.id}`).then((r) => setPosts(r.items));
    }).catch((e) => setError(e.message));
  }, [handle]);

  if (error) return <Empty>{error}</Empty>;
  if (!u) return <div className="card h-40 animate-pulse bg-slate-100" />;
  const self = me?.id === u.id;
  const banned = u.bannedUntil && new Date(u.bannedUntil) > new Date();

  async function message() {
    const r = await api<{ id: string }>('/chat/dm', { body: { userId: u!.id }, requireAuth: true });
    router.push(`/chat?room=${r.id}`);
  }
  async function save() {
    try {
      await api('/users/me', { method: 'PATCH', body: draft });
      setU({ ...u!, ...draft });
      setEditing(false);
      refresh();
    } catch (e) { setToast((e as Error).message); }
  }
  async function ban(days: number) {
    try {
      const r = await api<{ bannedUntil: string | null }>(`/moderation/users/${u!.id}/ban`, { body: { days } });
      setU({ ...u!, bannedUntil: r.bannedUntil });
      setToast(days ? `Banned for ${days} day(s)` : 'Ban lifted');
    } catch (e) { setToast((e as Error).message); }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="card p-6">
        <div className="flex flex-wrap items-start gap-4">
          <Avatar user={u} size="h-16 w-16 text-xl" online={online.has(u.id)} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2"><h1 className="text-2xl font-bold">{u.name}</h1><RoleBadge role={u.role} /></div>
            <div className="text-sm text-slate-500">@{u.handle} · joined {new Date(u.createdAt).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })} · {online.has(u.id) ? <span className="text-emerald-600">● online</span> : 'offline'}</div>
            {banned && <div className="mt-1 text-sm text-rose-600">Suspended until {new Date(u.bannedUntil!).toLocaleDateString()}</div>}
            {editing ? (
              <div className="mt-3 space-y-2">
                <input className="input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
                <textarea className="input" maxLength={300} placeholder="A short bio" value={draft.bio} onChange={(e) => setDraft({ ...draft, bio: e.target.value })} />
                <div className="flex gap-2"><button className="btn-primary" onClick={save}>Save</button><button className="btn-ghost" onClick={() => setEditing(false)}>Cancel</button></div>
              </div>
            ) : u.bio && <p className="mt-3 text-slate-700">{u.bio}</p>}
          </div>
          <div className="flex gap-2">
            {self && !editing && <button className="btn-outline" onClick={() => { setDraft({ name: u.name, bio: u.bio ?? '' }); setEditing(true); }}>Edit profile</button>}
            {me && !self && <button className="btn-primary" onClick={message}>✉ Message</button>}
          </div>
        </div>
        <div className="mt-5 grid grid-cols-3 gap-3 text-center">
          {[['Karma', u.karma], ['Posts', u._count.posts], ['Comments', u._count.comments]].map(([l, v]) => (
            <div key={l as string} className="rounded-lg bg-slate-50 py-3"><div className="text-xl font-bold">{v}</div><div className="text-xs text-slate-500">{l}</div></div>
          ))}
        </div>
        {isMod(me?.role) && !self && u.role !== 'ADMIN' && (
          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 text-sm">
            <span className="text-xs font-semibold uppercase text-slate-400">Moderate</span>
            {banned ? <button className="btn-outline py-1" onClick={() => ban(0)}>Lift ban</button>
              : [1, 7, 30].map((d) => <button key={d} className="btn-outline py-1" onClick={() => ban(d)}>Ban {d}d</button>)}
          </div>
        )}
      </div>
      <h2 className="font-semibold">Recent posts</h2>
      {!posts ? <div className="card h-24 animate-pulse bg-slate-100" /> : posts.length ? <div className="space-y-3">{posts.map((p) => <PostRow key={p.id} post={p} />)}</div> : <Empty>No posts yet.</Empty>}
      {toast && <Toast msg={toast} onDone={() => setToast('')} />}
    </div>
  );
}
