'use client';
import Link from 'next/link';
import { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { api, Author, Message, timeAgo, upload } from '@/lib/api';
import { useSession } from '@/components/Session';
import { Avatar, Empty, FlagButton, Modal, RoleBadge, Toast } from '@/components/ui';
import { renderMarkdown } from '@/components/Markdown';

interface Channel { id: string; name: string; slug: string; topic: string | null; members: number; joined: boolean; unread: number }
interface Dm { id: string; other?: Author; online: boolean; unread: number; last: { text: string; at: string } | null }
interface RoomInfo { id: string; kind: 'CHANNEL' | 'DM'; name: string | null; slug: string | null; topic: string | null }
type Member = Author & { online: boolean };

const sameDay = (a: string, b: string) => new Date(a).toDateString() === new Date(b).toDateString();

function ChatApp() {
  const router = useRouter();
  const sp = useSearchParams();
  const { me, loading, socket, connected, online } = useSession();
  const [channels, setChannels] = useState<Channel[]>([]);
  const [dms, setDms] = useState<Dm[]>([]);
  const [room, setRoom] = useState<RoomInfo | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [typing, setTyping] = useState<Record<string, string>>({});
  const [text, setText] = useState('');
  const [toast, setToast] = useState('');
  const [modal, setModal] = useState<'channel' | 'dm' | null>(null);
  const [showMembers, setShowMembers] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const typingSent = useRef(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const roomId = sp.get('room');

  useEffect(() => { if (!loading && !me) router.replace('/login?next=/chat'); }, [loading, me, router]);

  const loadRooms = useCallback(async () => {
    const r = await api<{ channels: Channel[]; dms: Dm[] }>('/chat/rooms');
    setChannels(r.channels);
    setDms(r.dms.sort((a, b) => (b.last?.at ?? '').localeCompare(a.last?.at ?? '')));
    return r;
  }, []);

  // initial rooms; default to #general
  useEffect(() => {
    if (!me) return;
    loadRooms().then((r) => { if (!roomId && r.channels[0]) router.replace(`/chat?room=${r.channels[0].id}`); });
    const t = setInterval(loadRooms, 30_000);
    return () => clearInterval(t);
  }, [me, loadRooms]); // eslint-disable-line react-hooks/exhaustive-deps

  // open a room: history over REST, live updates via the socket room
  useEffect(() => {
    if (!me || !roomId) return;
    let cancelled = false;
    setMessages([]);
    setTyping({});
    api<{ room: RoomInfo; messages: Message[]; hasMore: boolean; members: Member[] }>(`/chat/rooms/${roomId}/messages`)
      .then((r) => {
        if (cancelled) return;
        setRoom(r.room);
        setMessages(r.messages);
        setHasMore(r.hasMore);
        setMembers(r.members);
        stick.current = true;
        api(`/chat/rooms/${roomId}/read`, { method: 'POST' }).then(loadRooms);
      })
      .catch((e) => setToast(e.message));
    return () => { cancelled = true; };
  }, [me, roomId, loadRooms]);

  useEffect(() => {
    if (!socket || !roomId || !connected) return;
    socket.emit('room:join', roomId, (r: { ok: boolean; error?: string }) => { if (!r.ok) setToast(r.error ?? 'Could not join room'); });
    const onMsg = (m: Message) => {
      if (m.roomId !== roomId) { loadRooms(); return; }
      setMessages((xs) => (xs.some((x) => x.id === m.id) ? xs : [...xs, m]));
      setTyping((t) => { const n = { ...t }; delete n[m.author.id]; return n; });
      if (document.visibilityState === 'visible') api(`/chat/rooms/${roomId}/read`, { method: 'POST' }).catch(() => undefined);
    };
    const onTyping = (e: { roomId: string; userId: string; handle: string; isTyping: boolean }) => {
      if (e.roomId !== roomId) return;
      setTyping((t) => { const n = { ...t }; if (e.isTyping) n[e.userId] = e.handle; else delete n[e.userId]; return n; });
    };
    const refresh = () => loadRooms();
    socket.on('message:new', onMsg);
    socket.on('typing', onTyping);
    socket.on('notify:new', refresh);
    socket.on('room:created', refresh);
    return () => {
      socket.emit('room:leave', roomId);
      socket.off('message:new', onMsg);
      socket.off('typing', onTyping);
      socket.off('notify:new', refresh);
      socket.off('room:created', refresh);
    };
  }, [socket, roomId, connected, loadRooms]);

  // typing entries expire if the "stopped" event never arrives
  useEffect(() => {
    if (!Object.keys(typing).length) return;
    const t = setTimeout(() => setTyping({}), 6000);
    return () => clearTimeout(t);
  }, [typing]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  async function older() {
    if (!messages[0]) return;
    const el = scroller.current;
    const before = el?.scrollHeight ?? 0;
    const r = await api<{ messages: Message[]; hasMore: boolean }>(`/chat/rooms/${roomId}/messages?before=${encodeURIComponent(messages[0].createdAt)}`);
    stick.current = false;
    setMessages((xs) => [...r.messages, ...xs]);
    setHasMore(r.hasMore);
    requestAnimationFrame(() => { if (el) el.scrollTop = el.scrollHeight - before; });
  }

  function send(payload: { text?: string; fileUrl?: string; fileName?: string; type?: 'TEXT' | 'IMAGE' | 'FILE' }) {
    if (!roomId) return;
    stick.current = true;
    const viaRest = () => api<Message>(`/chat/rooms/${roomId}/messages`, { body: payload })
      .then((m) => setMessages((xs) => (xs.some((x) => x.id === m.id) ? xs : [...xs, m])))
      .catch((e) => setToast(e.message));
    if (socket && connected) {
      socket.timeout(5000).emit('message:send', { roomId, ...payload }, (err: Error | null, r?: { ok: boolean; error?: string; message?: Message }) => {
        if (err) return viaRest();
        if (!r?.ok) return setToast(r?.error ?? 'Message failed');
        if (r.message) setMessages((xs) => (xs.some((x) => x.id === r.message!.id) ? xs : [...xs, r.message!]));
      });
    } else viaRest();
  }

  function onType(v: string) {
    setText(v);
    if (!socket || !roomId) return;
    const now = Date.now();
    if (v && now - typingSent.current > 2000) { socket.emit('typing', { roomId, isTyping: true }); typingSent.current = now; }
    if (!v) { socket.emit('typing', { roomId, isTyping: false }); typingSent.current = 0; }
  }
  function submit(e: React.FormEvent) {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    send({ text: t, type: 'TEXT' });
    setText('');
    socket?.emit('typing', { roomId, isTyping: false });
    typingSent.current = 0;
  }
  async function attach(file?: File) {
    if (!file) return;
    try {
      const r = await upload(file);
      send({ fileUrl: r.url, fileName: r.filename, type: r.isImage ? 'IMAGE' : 'FILE' });
    } catch (e) { setToast((e as Error).message); }
  }

  if (!me) return null;
  const otherOf = dms.find((d) => d.id === roomId)?.other;
  const title = room?.kind === 'DM' ? (otherOf ? otherOf.name : 'Direct message') : `# ${room?.slug ?? ''}`;
  const typers = Object.values(typing);

  return (
    <div className="card grid h-[calc(100vh-7.5rem)] min-h-[480px] overflow-hidden md:grid-cols-[240px_1fr] lg:grid-cols-[240px_1fr_auto]">
      {/* sidebar */}
      <aside className={`flex-col border-r border-slate-200 bg-slate-50 ${roomId ? 'hidden md:flex' : 'flex'}`}>
        <div className="flex items-center justify-between px-4 pb-1 pt-4 text-xs font-semibold uppercase tracking-wide text-slate-500">Channels<button className="text-base text-slate-400 hover:text-brand-600" title="New channel" onClick={() => setModal('channel')}>+</button></div>
        <ul className="px-2">
          {channels.map((c) => (
            <li key={c.id}><Link href={`/chat?room=${c.id}`} className={`flex items-center rounded-md px-2 py-1.5 text-sm ${c.id === roomId ? 'bg-brand-600 text-white' : c.unread ? 'font-semibold text-slate-900 hover:bg-slate-200' : 'text-slate-600 hover:bg-slate-200'}`}>
              <span className="mr-1 opacity-60">#</span>{c.slug}{c.unread > 0 && c.id !== roomId && <span className="ml-auto rounded-full bg-rose-500 px-1.5 text-[10px] font-bold text-white">{c.unread}</span>}
            </Link></li>
          ))}
        </ul>
        <div className="flex items-center justify-between px-4 pb-1 pt-4 text-xs font-semibold uppercase tracking-wide text-slate-500">Direct messages<button className="text-base text-slate-400 hover:text-brand-600" title="New message" onClick={() => setModal('dm')}>+</button></div>
        <ul className="flex-1 overflow-y-auto px-2 pb-3">
          {dms.map((d) => (
            <li key={d.id}><Link href={`/chat?room=${d.id}`} className={`flex items-center gap-2 rounded-md px-2 py-1.5 text-sm ${d.id === roomId ? 'bg-brand-600 text-white' : 'text-slate-700 hover:bg-slate-200'}`}>
              <Avatar user={d.other ?? null} size="h-6 w-6" online={d.other ? online.has(d.other.id) : false} />
              <div className="min-w-0 flex-1"><div className={`truncate ${d.unread ? 'font-semibold' : ''}`}>{d.other?.name ?? 'Unknown'}</div>{d.last && <div className={`truncate text-[11px] ${d.id === roomId ? 'text-brand-100' : 'text-slate-400'}`}>{d.last.text}</div>}</div>
              {d.unread > 0 && d.id !== roomId && <span className="rounded-full bg-rose-500 px-1.5 text-[10px] font-bold text-white">{d.unread}</span>}
            </Link></li>
          ))}
          {!dms.length && <li className="px-2 py-1 text-xs text-slate-400">No conversations yet</li>}
        </ul>
      </aside>

      {/* conversation */}
      <section className={`min-w-0 flex-col ${roomId ? 'flex' : 'hidden md:flex'}`}>
        {!roomId || !room ? <div className="m-auto"><Empty>Pick a channel or conversation</Empty></div> : (
          <>
            <header className="flex items-center gap-3 border-b border-slate-200 px-4 py-3">
              <Link href="/chat" className="text-slate-400 md:hidden">←</Link>
              {room.kind === 'DM' && otherOf && <Avatar user={otherOf} online={online.has(otherOf.id)} />}
              <div className="min-w-0">
                <div className="font-semibold">{title}</div>
                <div className="truncate text-xs text-slate-500">{room.kind === 'DM' ? (otherOf && online.has(otherOf.id) ? 'Online' : 'Offline') : room.topic}</div>
              </div>
              <span className={`ml-auto h-2 w-2 rounded-full ${connected ? 'bg-emerald-500' : 'bg-amber-400'}`} title={connected ? 'Live' : 'Reconnecting… messages will be sent over HTTP'} />
              <button className="btn-ghost px-2 text-xs" onClick={() => setShowMembers(!showMembers)}>👥 {members.length}</button>
            </header>
            <div ref={scroller} className="flex-1 overflow-y-auto px-4 py-3" onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
              {hasMore && <div className="mb-3 text-center"><button className="btn-outline py-1 text-xs" onClick={older}>Load older messages</button></div>}
              {messages.map((m, i) => {
                const prev = messages[i - 1];
                const grouped = prev && prev.author.id === m.author.id && new Date(m.createdAt).getTime() - new Date(prev.createdAt).getTime() < 5 * 60_000;
                const dayBreak = !prev || !sameDay(prev.createdAt, m.createdAt);
                return (
                  <div key={m.id}>
                    {dayBreak && <div className="my-3 flex items-center gap-3 text-[11px] text-slate-400"><div className="h-px flex-1 bg-slate-200" />{new Date(m.createdAt).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}<div className="h-px flex-1 bg-slate-200" /></div>}
                    <div className={`group flex gap-3 rounded-md px-1 hover:bg-slate-50 ${grouped && !dayBreak ? 'mt-0' : 'mt-3'}`}>
                      <div className="w-9 shrink-0">{(!grouped || dayBreak) && <Avatar user={m.author} size="h-9 w-9" online={online.has(m.author.id)} />}</div>
                      <div className="min-w-0 flex-1">
                        {(!grouped || dayBreak) && (
                          <div className="flex items-baseline gap-2"><Link href={`/u/${m.author.handle}`} className="text-sm font-semibold hover:underline">{m.author.name}</Link><RoleBadge role={m.author.role} /><span className="text-[11px] text-slate-400" title={new Date(m.createdAt).toLocaleString()}>{new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span></div>
                        )}
                        {m.removed ? <p className="text-sm italic text-slate-400">{m.text}</p> : (
                          <>
                            {m.text && <div className="md-body break-words text-sm" dangerouslySetInnerHTML={{ __html: renderMarkdown(m.text) }} />}
                            {m.fileUrl && m.type === 'IMAGE' && <a href={m.fileUrl} target="_blank" rel="noreferrer"><img src={m.fileUrl} alt={m.fileName ?? ''} className="mt-1 max-h-64 rounded-lg border border-slate-200" /></a>}
                            {m.fileUrl && m.type === 'FILE' && <a href={m.fileUrl} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm hover:bg-slate-50">📎 {m.fileName}</a>}
                          </>
                        )}
                      </div>
                      {!m.removed && m.author.id !== me.id && <div className="invisible self-start group-hover:visible"><FlagButton target={{ messageId: m.id }} small /></div>}
                    </div>
                  </div>
                );
              })}
              {!messages.length && <p className="py-10 text-center text-sm text-slate-400">No messages yet. Say hi 👋</p>}
            </div>
            <div className="h-5 px-4 text-xs italic text-slate-500">{typers.length === 1 ? `@${typers[0]} is typing…` : typers.length > 1 ? `${typers.slice(0, 2).map((h) => '@' + h).join(', ')}${typers.length > 2 ? ' and others' : ''} are typing…` : ''}</div>
            <form onSubmit={submit} className="flex items-end gap-2 border-t border-slate-200 p-3">
              <button type="button" className="btn-ghost px-2.5" title="Attach a file" onClick={() => fileRef.current?.click()}>📎</button>
              <input ref={fileRef} type="file" hidden accept="image/*,.pdf,.txt" onChange={(e) => { attach(e.target.files?.[0]); e.target.value = ''; }} />
              <textarea rows={1} className="input max-h-32 resize-none" placeholder={room.kind === 'DM' ? `Message ${otherOf?.name ?? ''}` : `Message #${room.slug}`} value={text}
                onChange={(e) => onType(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(e as unknown as React.FormEvent); } }}
                onPaste={(e) => { const f = e.clipboardData.files[0]; if (f) { e.preventDefault(); attach(f); } }} />
              <button className="btn-primary" disabled={!text.trim()}>Send</button>
            </form>
          </>
        )}
      </section>

      {/* members */}
      {room && showMembers && (
        <aside className="hidden w-56 overflow-y-auto border-l border-slate-200 p-3 lg:block">
          <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Members · {members.filter((m) => online.has(m.id)).length} online</div>
          <ul className="space-y-1">
            {[...members].sort((a, b) => Number(online.has(b.id)) - Number(online.has(a.id))).map((m) => (
              <li key={m.id}><Link href={`/u/${m.handle}`} className={`flex items-center gap-2 rounded px-1 py-1 text-sm hover:bg-slate-50 ${online.has(m.id) ? '' : 'opacity-60'}`}><Avatar user={m} size="h-6 w-6" online={online.has(m.id)} />{m.name}</Link></li>
            ))}
          </ul>
        </aside>
      )}

      {modal === 'channel' && <NewChannel onClose={() => setModal(null)} onCreated={(id) => { setModal(null); loadRooms(); router.push(`/chat?room=${id}`); }} />}
      {modal === 'dm' && <NewDm onClose={() => setModal(null)} onOpen={(id) => { setModal(null); loadRooms(); router.push(`/chat?room=${id}`); }} />}
      {toast && <Toast msg={toast} onDone={() => setToast('')} />}
    </div>
  );
}

function NewChannel({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const [f, setF] = useState({ name: '', topic: '' });
  const [error, setError] = useState('');
  return (
    <Modal title="Create a channel" onClose={onClose}>
      <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); try { const r = await api<{ id: string }>('/chat/channels', { body: f }); onCreated(r.id); } catch (err) { setError((err as Error).message); } }}>
        <div><label className="label">Name</label><input className="input" required minLength={2} maxLength={40} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. design-crit" /></div>
        <div><label className="label">Topic</label><input className="input" maxLength={200} value={f.topic} onChange={(e) => setF({ ...f, topic: e.target.value })} /></div>
        {error && <p className="text-sm text-rose-600">{error}</p>}
        <button className="btn-primary w-full">Create</button>
      </form>
    </Modal>
  );
}

function NewDm({ onClose, onOpen }: { onClose: () => void; onOpen: (id: string) => void }) {
  const { me, online } = useSession();
  const [q, setQ] = useState('');
  const [users, setUsers] = useState<Author[]>([]);
  useEffect(() => {
    const t = setTimeout(() => api<Author[]>(`/users?q=${encodeURIComponent(q)}`).then((u) => setUsers(u.filter((x) => x.id !== me?.id))), 200);
    return () => clearTimeout(t);
  }, [q, me]);
  return (
    <Modal title="New direct message" onClose={onClose}>
      <input className="input" autoFocus placeholder="Search by name or @handle" value={q} onChange={(e) => setQ(e.target.value)} />
      <ul className="mt-3 max-h-72 space-y-1 overflow-y-auto">
        {users.map((u) => (
          <li key={u.id}><button className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-slate-50" onClick={async () => { const r = await api<{ id: string }>('/chat/dm', { body: { userId: u.id } }); onOpen(r.id); }}>
            <Avatar user={u} online={online.has(u.id)} /><div><div className="text-sm font-medium">{u.name}</div><div className="text-xs text-slate-500">@{u.handle}</div></div>
          </button></li>
        ))}
      </ul>
    </Modal>
  );
}

export default function Page() {
  return <Suspense><ChatApp /></Suspense>;
}
