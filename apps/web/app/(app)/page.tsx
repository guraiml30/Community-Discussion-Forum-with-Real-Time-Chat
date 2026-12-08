'use client';
import Link from 'next/link';
import { Suspense, useEffect, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { api, Category, PostCard } from '@/lib/api';
import { useSession } from '@/components/Session';
import { PostRow } from '@/components/PostList';
import { Empty } from '@/components/ui';

interface Feed { page: number; pages: number; total: number; items: PostCard[] }

function FeedPage() {
  const sp = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const { me } = useSession();
  const sort = (sp.get('sort') as 'hot' | 'new' | 'top') || 'hot';
  const category = sp.get('category') || '';
  const tag = sp.get('tag') || '';
  const page = Number(sp.get('page') || 1);
  const [feed, setFeed] = useState<Feed | null>(null);
  const [cats, setCats] = useState<Category[]>([]);
  const [tags, setTags] = useState<{ name: string; slug: string; posts: number }[]>([]);
  const [error, setError] = useState('');

  const go = (patch: Record<string, string | number | null>) => {
    const p = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(patch)) (v === null || v === '' ? p.delete(k) : p.set(k, String(v)));
    if (!('page' in patch)) p.delete('page');
    router.push(`${path}?${p.toString()}`);
  };

  useEffect(() => {
    api<Category[]>('/categories').then(setCats).catch(() => undefined);
    api<typeof tags>('/tags').then(setTags).catch(() => undefined);
  }, []);
  useEffect(() => {
    setFeed(null);
    const q = new URLSearchParams({ sort, page: String(page) });
    if (category) q.set('category', category);
    if (tag) q.set('tag', tag);
    api<Feed>(`/posts?${q}`).then(setFeed).catch((e) => setError(e.message));
  }, [sort, category, tag, page]);

  const activeCat = cats.find((c) => c.slug === category);

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_260px]">
      <section>
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <div className="flex rounded-lg bg-white p-1 shadow-sm ring-1 ring-slate-200">
            {(['hot', 'new', 'top'] as const).map((s) => (
              <button key={s} onClick={() => go({ sort: s === 'hot' ? null : s })} className={`rounded-md px-3 py-1.5 text-sm capitalize ${sort === s ? 'bg-brand-600 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>
                {s === 'hot' ? '🔥 Hot' : s === 'new' ? '✨ New' : '🏆 Top'}
              </button>
            ))}
          </div>
          {(activeCat || tag) && (
            <div className="flex items-center gap-1 text-sm">
              {activeCat && <span className="chip text-white" style={{ background: activeCat.color }}>{activeCat.name}</span>}
              {tag && <span className="chip bg-slate-200 text-slate-700">#{tag}</span>}
              <button className="text-xs text-slate-500 underline" onClick={() => go({ category: null, tag: null })}>clear</button>
            </div>
          )}
          <Link href={me ? `/new${category ? `?category=${category}` : ''}` : '/login?next=/new'} className="btn-primary ml-auto">+ New post</Link>
        </div>
        {error && <p className="text-rose-600">{error}</p>}
        {!feed ? (
          <div className="space-y-3">{[0, 1, 2, 3].map((i) => <div key={i} className="card h-28 animate-pulse bg-slate-100" />)}</div>
        ) : feed.items.length ? (
          <div className="space-y-3">{feed.items.map((p) => <PostRow key={p.id} post={p} />)}</div>
        ) : <Empty>No posts here yet. Start the conversation!</Empty>}
        {feed && feed.pages > 1 && (
          <div className="mt-5 flex items-center justify-center gap-3 text-sm">
            <button className="btn-outline" disabled={page <= 1} onClick={() => go({ page: page - 1 })}>← Prev</button>
            <span className="text-slate-500">Page {page} of {feed.pages}</span>
            <button className="btn-outline" disabled={page >= feed.pages} onClick={() => go({ page: page + 1 })}>Next →</button>
          </div>
        )}
      </section>
      <aside className="space-y-4">
        <div className="card p-4">
          <h3 className="mb-2 text-sm font-semibold">Categories</h3>
          <ul className="space-y-0.5 text-sm">
            <li><button onClick={() => go({ category: null })} className={`w-full rounded px-2 py-1 text-left ${!category ? 'bg-slate-100 font-medium' : 'hover:bg-slate-50'}`}>All discussions</button></li>
            {cats.map((c) => (
              <li key={c.id}>
                <button onClick={() => go({ category: c.slug })} className={`flex w-full items-center gap-2 rounded px-2 py-1 text-left ${category === c.slug ? 'bg-slate-100 font-medium' : 'hover:bg-slate-50'}`}>
                  <span className="h-2.5 w-2.5 rounded-full" style={{ background: c.color }} />{c.name}<span className="ml-auto text-xs text-slate-400">{c.posts}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
        {tags.length > 0 && (
          <div className="card p-4">
            <h3 className="mb-2 text-sm font-semibold">Popular tags</h3>
            <div className="flex flex-wrap gap-1.5">
              {tags.map((t) => <button key={t.slug} onClick={() => go({ tag: tag === t.slug ? null : t.slug })} className={`chip ${tag === t.slug ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}>#{t.name} <span className="opacity-60">{t.posts}</span></button>)}
            </div>
          </div>
        )}
        <div className="card bg-gradient-to-br from-brand-600 to-violet-700 p-4 text-sm text-white">
          <div className="font-semibold">Prefer real-time?</div>
          <p className="mt-1 text-brand-100">Jump into live channels and DMs. See who's online and typing.</p>
          <Link href="/chat" className="mt-3 inline-block rounded-lg bg-white/15 px-3 py-1.5 font-medium hover:bg-white/25">Open chat →</Link>
        </div>
      </aside>
    </div>
  );
}

export default function Page() {
  return <Suspense><FeedPage /></Suspense>;
}
