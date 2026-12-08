'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { api, isMod, timeAgo } from '@/lib/api';
import { useSession } from '@/components/Session';
import { Avatar, Toast } from '@/components/ui';

interface Note { id: string; kind: string; payload: { title: string; body?: string; url?: string }; seen: boolean; createdAt: string }
const ICON: Record<string, string> = { mention: '@', reply: '↩', dm: '✉', digest: '📰', mod: '🛡', system: '🔔' };

function Bell() {
  const { socket, unread, setUnread } = useSession();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Note[]>([]);
  const [toast, setToast] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const router = useRouter();

  useEffect(() => {
    if (!socket) return;
    const onNew = (n: Note) => { setItems((x) => [n, ...x].slice(0, 40)); setToast(n.payload.title); };
    socket.on('notify:new', onNew);
    return () => { socket.off('notify:new', onNew); };
  }, [socket]);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, []);

  async function toggle() {
    if (!open) {
      const r = await api<{ items: Note[]; unread: number }>('/notify');
      setItems(r.items);
      if (r.unread) { await api('/notify/seen', { method: 'POST' }); setUnread(0); }
    }
    setOpen(!open);
  }

  return (
    <div className="relative" ref={ref}>
      <button className="btn-ghost relative px-2.5" onClick={toggle} aria-label="Notifications">
        🔔{unread > 0 && <span className="absolute -right-0.5 -top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white">{unread}</span>}
      </button>
      {open && (
        <div className="absolute right-0 z-40 mt-2 w-80 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl">
          <div className="border-b border-slate-100 px-4 py-2.5 text-sm font-semibold">Notifications</div>
          <ul className="max-h-[28rem] overflow-y-auto">
            {items.map((n) => (
              <li key={n.id}>
                <button className={`flex w-full gap-3 border-b border-slate-50 px-4 py-3 text-left text-sm hover:bg-slate-50 ${n.seen ? '' : 'bg-brand-50/60'}`} onClick={() => { setOpen(false); if (n.payload.url) router.push(n.payload.url); }}>
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand-100 text-xs font-bold text-brand-700">{ICON[n.kind] ?? '🔔'}</span>
                  <div className="min-w-0"><div className="font-medium">{n.payload.title}</div>{n.payload.body && <div className="truncate text-xs text-slate-500">{n.payload.body}</div>}<div className="text-[11px] text-slate-400">{timeAgo(n.createdAt)}</div></div>
                </button>
              </li>
            ))}
            {!items.length && <li className="px-4 py-8 text-center text-sm text-slate-400">No notifications yet</li>}
          </ul>
        </div>
      )}
      {toast && <Toast msg={`🔔 ${toast}`} onDone={() => setToast('')} />}
    </div>
  );
}

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const { me, loading, connected } = useSession();
  const [q, setQ] = useState('');
  const nav = [
    { href: '/', label: 'Forum', show: true },
    { href: '/chat', label: 'Chat', show: !!me },
    { href: '/bookmarks', label: 'Saved', show: !!me },
    { href: '/mod', label: 'Moderation', show: isMod(me?.role) },
  ].filter((n) => n.show);
  const active = (h: string) => (h === '/' ? path === '/' || path.startsWith('/post') || path.startsWith('/new') : path.startsWith(h));

  async function logout() {
    await api('/auth/logout', { method: 'POST' });
    location.href = '/login';
  }

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-2.5">
          <Link href="/" className="flex items-center gap-2 text-lg font-bold"><img src="/icon.svg" alt="" className="h-8 w-8" /><span className="hidden sm:inline">Agora</span></Link>
          <nav className="flex gap-1 text-sm">
            {nav.map((n) => <Link key={n.href} href={n.href} className={`rounded-lg px-3 py-1.5 ${active(n.href) ? 'bg-brand-50 font-semibold text-brand-700' : 'text-slate-600 hover:bg-slate-100'}`}>{n.label}</Link>)}
          </nav>
          <form className="ml-auto hidden max-w-xs flex-1 md:block" onSubmit={(e) => { e.preventDefault(); router.push(`/search?q=${encodeURIComponent(q)}`); }}>
            <input className="input py-1.5" placeholder="Search Agora…" value={q} onChange={(e) => setQ(e.target.value)} />
          </form>
          {loading ? null : me ? (
            <div className="ml-auto flex items-center gap-1 md:ml-0">
              <span className={`hidden h-2 w-2 rounded-full sm:inline-block ${connected ? 'bg-emerald-500' : 'bg-slate-300'}`} title={connected ? 'Live: connected' : 'Reconnecting…'} />
              <Bell />
              <Link href={`/u/${me.handle}`} className="flex items-center gap-2 rounded-lg px-2 py-1 hover:bg-slate-100"><Avatar user={me} size="h-7 w-7" /><span className="hidden text-sm lg:inline">@{me.handle}</span></Link>
              <button className="btn-ghost hidden px-2 text-xs sm:inline-flex" onClick={logout}>Sign out</button>
            </div>
          ) : <Link href="/login" className="btn-primary ml-auto md:ml-0">Sign in</Link>}
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-5">{children}</main>
    </div>
  );
}
