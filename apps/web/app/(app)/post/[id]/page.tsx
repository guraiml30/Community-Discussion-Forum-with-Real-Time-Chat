'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { api, CommentNode, isMod, PostCard, timeAgo } from '@/lib/api';
import { useSession } from '@/components/Session';
import { Markdown } from '@/components/Markdown';
import { Empty, FlagButton, Toast, UserLink, VoteBox } from '@/components/ui';

type Post = PostCard & { contentMd: string; bookmarked: boolean; editedAt: string | null; comments: CommentNode[] };

function Composer({ onSubmit, placeholder, autoFocus, onCancel, initial = '' }: { onSubmit: (md: string) => Promise<void>; placeholder: string; autoFocus?: boolean; onCancel?: () => void; initial?: string }) {
  const [md, setMd] = useState(initial);
  const [busy, setBusy] = useState(false);
  return (
    <form className="space-y-2" onSubmit={async (e) => { e.preventDefault(); if (!md.trim()) return; setBusy(true); try { await onSubmit(md); setMd(''); } finally { setBusy(false); } }}>
      <textarea className="input min-h-[80px]" placeholder={placeholder} value={md} autoFocus={autoFocus} onChange={(e) => setMd(e.target.value)} />
      <div className="flex justify-end gap-2">
        {onCancel && <button type="button" className="btn-ghost" onClick={onCancel}>Cancel</button>}
        <button className="btn-primary" disabled={busy || !md.trim()}>{busy ? 'Posting…' : initial ? 'Save' : 'Comment'}</button>
      </div>
    </form>
  );
}

function Comment({ c, depth, post, reload, notify }: { c: CommentNode; depth: number; post: Post; reload: () => void; notify: (m: string) => void }) {
  const { me } = useSession();
  const [node, setNode] = useState(c);
  const [replying, setReplying] = useState(false);
  const [editing, setEditing] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => setNode(c), [c]);
  const gone = node.removed || !!node.deletedAt;
  const mine = me && node.author?.id === me.id;

  async function vote(type: 'UP' | 'DOWN') {
    if (!me) { location.href = '/login'; return; }
    const r = await api<{ score: number; myVote: 'UP' | 'DOWN' | null }>(`/comments/${node.id}/vote`, { body: { type } });
    setNode({ ...node, ...r });
  }
  async function reply(md: string) {
    const r = await api<{ held: boolean }>('/comments', { body: { postId: post.id, parentId: node.id, contentMd: md } });
    setReplying(false);
    if (r.held) notify('Your reply was held for moderator review.');
    reload();
  }
  async function del() {
    if (!confirm('Delete this comment?')) return;
    await api(`/comments/${node.id}`, { method: 'DELETE' });
    reload();
  }
  async function edit(md: string) {
    await api(`/comments/${node.id}`, { method: 'PATCH', body: { contentMd: md } });
    setEditing(false);
    reload();
  }

  return (
    <div id={`c-${node.id}`} className={depth ? 'border-l-2 border-slate-100 pl-4' : ''}>
      <div className="flex gap-2 py-2">
        <VoteBox score={node.score} myVote={node.myVote} onVote={vote} disabled={gone || !!mine} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-xs text-slate-500">
            {gone ? <span className="italic">[{node.removed ? 'removed' : 'deleted'}]</span> : <UserLink user={node.author} />}
            {node.author?.id === post.author.id && !gone && <span className="chip bg-brand-50 text-brand-700">OP</span>}
            <span>· {timeAgo(node.createdAt)}</span>
            {node.replies.length > 0 && <button className="text-slate-400 hover:text-slate-600" onClick={() => setCollapsed(!collapsed)}>[{collapsed ? `+${node.replies.length}` : '–'}]</button>}
          </div>
          {editing ? <div className="mt-1"><Composer initial={node.contentMd} placeholder="Edit" onSubmit={edit} onCancel={() => setEditing(false)} /></div>
            : <Markdown source={gone ? (node.removed ? '_This comment was removed by a moderator._' : '_This comment was deleted._') : node.contentMd} className="mt-1 text-sm" />}
          {!gone && !editing && (
            <div className="mt-1 flex gap-3 text-xs text-slate-500">
              {me && !post.locked && depth < 8 && <button className="hover:text-brand-700" onClick={() => setReplying(!replying)}>↩ Reply</button>}
              {mine && <button className="hover:text-brand-700" onClick={() => setEditing(true)}>Edit</button>}
              {(mine || isMod(me?.role)) && <button className="hover:text-rose-600" onClick={del}>Delete</button>}
              {me && !mine && <FlagButton target={{ commentId: node.id }} small />}
            </div>
          )}
          {replying && <div className="mt-2"><Composer autoFocus placeholder={`Reply to @${node.author?.handle}…`} onSubmit={reply} onCancel={() => setReplying(false)} /></div>}
        </div>
      </div>
      {!collapsed && node.replies.map((r) => <Comment key={r.id} c={r} depth={depth + 1} post={post} reload={reload} notify={notify} />)}
    </div>
  );
}

export default function PostPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { me } = useSession();
  const [post, setPost] = useState<Post | null>(null);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ title: '', contentMd: '' });

  const load = useCallback(() => api<Post>(`/posts/${id}`).then(setPost).catch((e) => setError(e.message)), [id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (post && location.hash.startsWith('#c-')) document.querySelector(location.hash)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [post]);

  if (error) return <Empty>{error}. <Link href="/" className="text-brand-600 underline">Back to the forum</Link></Empty>;
  if (!post) return <div className="card h-64 animate-pulse bg-slate-100" />;
  const mine = me?.id === post.author.id;
  const mod = isMod(me?.role);

  async function vote(type: 'UP' | 'DOWN') {
    if (!me) { router.push('/login'); return; }
    const r = await api<{ score: number; myVote: 'UP' | 'DOWN' | null }>(`/posts/${id}/vote`, { body: { type } });
    setPost((p) => p && { ...p, ...r });
  }
  async function bookmark() {
    const r = await api<{ bookmarked: boolean }>(`/posts/${id}/bookmark`, { method: 'POST' });
    setPost((p) => p && { ...p, ...r });
    setToast(r.bookmarked ? 'Saved to bookmarks' : 'Removed from bookmarks');
  }
  async function modToggle(field: 'pinned' | 'locked') {
    await api(`/posts/${id}/mod`, { method: 'PATCH', body: { [field]: !post![field] } });
    load();
  }
  async function remove() {
    if (!confirm('Delete this post?')) return;
    await api(`/posts/${id}`, { method: 'DELETE' });
    router.push('/');
  }
  async function saveEdit() {
    try {
      await api(`/posts/${id}`, { method: 'PATCH', body: draft });
      setEditing(false);
      load();
    } catch (e) { setToast((e as Error).message); }
  }
  async function comment(md: string) {
    const r = await api<{ held: boolean }>('/comments', { body: { postId: post!.id, contentMd: md } });
    if (r.held) setToast('Your comment was held for moderator review.');
    load();
  }

  return (
    <div className="mx-auto max-w-3xl">
      <Link href="/" className="text-sm text-slate-500 hover:text-brand-700">← All discussions</Link>
      <article className="card mt-3 flex gap-4 p-5">
        <VoteBox score={post.score} myVote={post.myVote} onVote={vote} disabled={mine} />
        <div className="min-w-0 flex-1">
          <div className="mb-2 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
            <Link href={`/?category=${post.category.slug}`} className="chip text-white" style={{ background: post.category.color }}>{post.category.name}</Link>
            {post.pinned && <span className="chip bg-brand-100 text-brand-700">📌 Pinned</span>}
            {post.locked && <span className="chip bg-slate-100 text-slate-600">🔒 Locked</span>}
            {post.status === 'PENDING' && <span className="chip bg-amber-100 text-amber-800">Held for review: only you and moderators can see this</span>}
            {post.status === 'REMOVED' && <span className="chip bg-rose-100 text-rose-700">Removed</span>}
            <UserLink user={post.author} /> · {timeAgo(post.createdAt)}{post.editedAt && <span title={new Date(post.editedAt).toLocaleString()}> · edited</span>}
          </div>
          {editing ? (
            <div className="space-y-2">
              <input className="input text-lg font-semibold" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
              <textarea className="input min-h-[240px] font-mono text-sm" value={draft.contentMd} onChange={(e) => setDraft({ ...draft, contentMd: e.target.value })} />
              <div className="flex justify-end gap-2"><button className="btn-ghost" onClick={() => setEditing(false)}>Cancel</button><button className="btn-primary" onClick={saveEdit}>Save changes</button></div>
            </div>
          ) : (
            <>
              <h1 className="text-2xl font-bold leading-tight">{post.title}</h1>
              <Markdown source={post.contentMd} className="mt-3" />
            </>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-1.5 text-xs">
            {post.tags.map((t) => <Link key={t.slug} href={`/?tag=${t.slug}`} className="chip bg-slate-100 text-slate-600">#{t.name}</Link>)}
          </div>
          {me && !editing && (
            <div className="mt-4 flex flex-wrap gap-1 border-t border-slate-100 pt-3 text-sm">
              <button className="btn-ghost px-2 py-1" onClick={bookmark}>{post.bookmarked ? '★ Saved' : '☆ Save'}</button>
              {mine && <button className="btn-ghost px-2 py-1" onClick={() => { setDraft({ title: post.title, contentMd: post.contentMd }); setEditing(true); }}>✏️ Edit</button>}
              {(mine || mod) && <button className="btn-danger px-2 py-1" onClick={remove}>🗑 Delete</button>}
              {mod && <button className="btn-ghost px-2 py-1" onClick={() => modToggle('pinned')}>{post.pinned ? 'Unpin' : '📌 Pin'}</button>}
              {mod && <button className="btn-ghost px-2 py-1" onClick={() => modToggle('locked')}>{post.locked ? 'Unlock' : '🔒 Lock'}</button>}
              {!mine && <span className="ml-auto"><FlagButton target={{ postId: post.id }} /></span>}
            </div>
          )}
        </div>
      </article>

      <section id="comments" className="card mt-4 p-5">
        <h2 className="mb-3 font-semibold">{post.commentCount} comment{post.commentCount === 1 ? '' : 's'}</h2>
        {post.locked ? <p className="mb-3 rounded-lg bg-slate-50 p-3 text-sm text-slate-500">🔒 This thread is locked. New comments are disabled.</p>
          : me ? <div className="mb-4"><Composer placeholder="Add to the discussion… (markdown and @mentions supported)" onSubmit={comment} /></div>
          : <p className="mb-3 text-sm"><Link className="text-brand-600 underline" href={`/login?next=/post/${post.id}`}>Sign in</Link> to join the discussion.</p>}
        {post.comments.length ? post.comments.map((c) => <Comment key={c.id} c={c} depth={0} post={post} reload={load} notify={setToast} />) : <p className="text-sm text-slate-400">No comments yet. Be the first!</p>}
      </section>
      {toast && <Toast msg={toast} onDone={() => setToast('')} />}
    </div>
  );
}
