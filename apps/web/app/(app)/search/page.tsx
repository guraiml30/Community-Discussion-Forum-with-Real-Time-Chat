'use client';
import Link from 'next/link';
import { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { api, Category, Role, timeAgo } from '@/lib/api';
import { Empty, RoleBadge } from '@/components/ui';

interface Hit { id: string; title: string; body: string; author: string; category: string; categoryName: string; tags: string[]; score: number; comments: number; createdAt: number; _formatted?: { title?: string; body?: string } }
interface Result { engine: string; hits: Hit[]; total: number; users: { id: string; name: string; handle: string; karma: number; role: Role }[] }

// Meilisearch highlights arrive as <mark> tags around escaped text; keep only those tags.
const safeMark = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/&lt;(\/?)mark&gt;/g, '<$1mark>');

function SearchPage() {
  const sp = useSearchParams();
  const router = useRouter();
  const q = sp.get('q') ?? '';
  const category = sp.get('category') ?? '';
  const [input, setInput] = useState(q);
  const [cats, setCats] = useState<Category[]>([]);
  const [res, setRes] = useState<Result | null>(null);

  useEffect(() => { api<Category[]>('/categories').then(setCats).catch(() => undefined); }, []);
  useEffect(() => {
    setInput(q);
    setRes(null);
    const p = new URLSearchParams({ q });
    if (category) p.set('category', category);
    api<Result>(`/search?${p}`).then(setRes).catch(() => setRes({ engine: 'error', hits: [], total: 0, users: [] }));
  }, [q, category]);

  const go = (nq: string, cat = category) => router.push(`/search?q=${encodeURIComponent(nq)}${cat ? `&category=${cat}` : ''}`);

  return (
    <div className="mx-auto max-w-3xl">
      <form onSubmit={(e) => { e.preventDefault(); go(input); }} className="flex gap-2">
        <input className="input text-base" autoFocus placeholder="Search posts, tags and people… typos are fine" value={input} onChange={(e) => setInput(e.target.value)} />
        <button className="btn-primary">Search</button>
      </form>
      <div className="mt-3 flex flex-wrap gap-1.5">
        <button onClick={() => go(q, '')} className={`chip ${!category ? 'bg-slate-800 text-white' : 'bg-slate-100 text-slate-600'}`}>All</button>
        {cats.map((c) => <button key={c.id} onClick={() => go(q, c.slug)} className={`chip ${category === c.slug ? 'text-white' : 'bg-slate-100 text-slate-600'}`} style={category === c.slug ? { background: c.color } : undefined}>{c.name}</button>)}
      </div>
      {!res ? <div className="mt-5 space-y-3">{[0, 1, 2].map((i) => <div key={i} className="card h-20 animate-pulse bg-slate-100" />)}</div> : (
        <>
          <p className="mt-4 text-xs text-slate-400">{res.total} result{res.total === 1 ? '' : 's'} · {res.engine === 'meilisearch' ? 'Meilisearch (typo-tolerant)' : 'database search'}</p>
          {res.users.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {res.users.map((u) => <Link key={u.id} href={`/u/${u.handle}`} className="card flex items-center gap-2 px-3 py-2 text-sm hover:border-brand-300"><span className="font-medium">{u.name}</span><span className="text-slate-400">@{u.handle}</span><RoleBadge role={u.role} /></Link>)}
            </div>
          )}
          <div className="mt-3 space-y-3">
            {res.hits.map((h) => (
              <Link key={h.id} href={`/post/${h.id}`} className="card block p-4 hover:border-brand-300">
                <div className="text-xs text-slate-500">{h.categoryName} · @{h.author} · {timeAgo(new Date(h.createdAt))} · ▲ {h.score} · 💬 {h.comments}</div>
                <div className="mt-1 font-semibold" dangerouslySetInnerHTML={{ __html: safeMark(h._formatted?.title ?? h.title) }} />
                <p className="mt-1 line-clamp-2 text-sm text-slate-600" dangerouslySetInnerHTML={{ __html: safeMark(h._formatted?.body ?? h.body.slice(0, 220)) }} />
                {h.tags.length > 0 && <div className="mt-2 flex gap-1">{h.tags.map((t) => <span key={t} className="chip bg-slate-100 text-slate-500">#{t}</span>)}</div>}
              </Link>
            ))}
            {!res.hits.length && !res.users.length && <Empty>Nothing matched “{q}”.</Empty>}
          </div>
        </>
      )}
    </div>
  );
}

export default function Page() {
  return <Suspense><SearchPage /></Suspense>;
}
