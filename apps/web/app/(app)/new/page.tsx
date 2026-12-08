'use client';
import { Suspense, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { api, Category, upload } from '@/lib/api';
import { useSession } from '@/components/Session';
import { Markdown } from '@/components/Markdown';

function NewPost() {
  const router = useRouter();
  const sp = useSearchParams();
  const { me, loading } = useSession();
  const [cats, setCats] = useState<Category[]>([]);
  const [f, setF] = useState({ title: '', categoryId: '', contentMd: '', tags: '' });
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const area = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => { if (!loading && !me) router.replace('/login?next=/new'); }, [loading, me, router]);
  useEffect(() => {
    api<Category[]>('/categories').then((c) => {
      setCats(c);
      const pre = c.find((x) => x.slug === sp.get('category')) ?? c[0];
      if (pre) setF((v) => ({ ...v, categoryId: v.categoryId || pre.id }));
    });
  }, [sp]);

  function insert(text: string) {
    const el = area.current;
    const at = el?.selectionStart ?? f.contentMd.length;
    const next = f.contentMd.slice(0, at) + text + f.contentMd.slice(el?.selectionEnd ?? at);
    setF({ ...f, contentMd: next });
    setTimeout(() => { el?.focus(); el?.setSelectionRange(at + text.length, at + text.length); });
  }
  async function attach(file?: File) {
    if (!file) return;
    try {
      const r = await upload(file);
      insert(r.isImage ? `\n![${r.filename}](${r.url})\n` : `[📎 ${r.filename}](${r.url})`);
    } catch (e) { setError((e as Error).message); }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const tags = f.tags.split(',').map((t) => t.trim()).filter(Boolean).slice(0, 5);
      const post = await api<{ id: string; held: boolean }>('/posts', { body: { title: f.title, categoryId: f.categoryId, contentMd: f.contentMd, tags } });
      router.push(`/post/${post.id}`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  const tools: [string, string][] = [['B', '**bold**'], ['I', '_italic_'], ['</>', '`code`'], ['❝', '\n> quote\n'], ['•', '\n- item\n'], ['🔗', '[text](https://)']];

  return (
    <form onSubmit={submit} className="mx-auto max-w-3xl space-y-4">
      <h1 className="text-2xl font-bold">Start a discussion</h1>
      <div className="card space-y-4 p-5">
        <div><label className="label">Title</label><input className="input text-lg" required minLength={5} maxLength={200} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="What do you want to talk about?" /></div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div><label className="label">Category</label>
            <select className="input" value={f.categoryId} onChange={(e) => setF({ ...f, categoryId: e.target.value })}>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
          </div>
          <div><label className="label">Tags (comma separated, up to 5)</label><input className="input" value={f.tags} onChange={(e) => setF({ ...f, tags: e.target.value })} placeholder="react, beginners" /></div>
        </div>
        <div>
          <div className="mb-1 flex items-center gap-1 border-b border-slate-200">
            {(['write', 'preview'] as const).map((t) => <button key={t} type="button" onClick={() => setTab(t)} className={`-mb-px border-b-2 px-3 py-1.5 text-sm capitalize ${tab === t ? 'border-brand-600 font-medium text-brand-700' : 'border-transparent text-slate-500'}`}>{t}</button>)}
            {tab === 'write' && (
              <div className="ml-auto flex gap-0.5">
                {tools.map(([l, t]) => <button key={l} type="button" className="rounded px-2 py-1 text-xs text-slate-600 hover:bg-slate-100" onClick={() => insert(t)}>{l}</button>)}
                <button type="button" className="rounded px-2 py-1 text-xs text-slate-600 hover:bg-slate-100" onClick={() => fileRef.current?.click()}>🖼 Upload</button>
                <input ref={fileRef} type="file" hidden accept="image/*,.pdf,.txt" onChange={(e) => { attach(e.target.files?.[0]); e.target.value = ''; }} />
              </div>
            )}
          </div>
          {tab === 'write' ? (
            <textarea ref={area} className="input min-h-[280px] font-mono text-sm" required value={f.contentMd} onChange={(e) => setF({ ...f, contentMd: e.target.value })}
              onPaste={(e) => { const file = e.clipboardData.files[0]; if (file) { e.preventDefault(); attach(file); } }}
              placeholder={'Markdown supported: **bold**, `code`, lists, > quotes, tables.\nMention people with @handle. Paste or upload images.'} />
          ) : <div className="min-h-[280px] rounded-lg border border-slate-200 p-4">{f.contentMd ? <Markdown source={f.contentMd} /> : <p className="text-sm text-slate-400">Nothing to preview</p>}</div>}
        </div>
        {error && <p className="text-sm text-rose-600">{error}</p>}
        <div className="flex items-center justify-between">
          <p className="text-xs text-slate-400">Posts are checked by an automatic filter. Flagged ones go to moderators first.</p>
          <button className="btn-primary" disabled={busy}>{busy ? 'Publishing…' : 'Publish'}</button>
        </div>
      </div>
    </form>
  );
}

export default function Page() {
  return <Suspense><NewPost /></Suspense>;
}
