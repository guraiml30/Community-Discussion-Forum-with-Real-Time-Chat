'use client';
import { useEffect, useState } from 'react';
import { api, PostCard } from '@/lib/api';
import { PostRow } from '@/components/PostList';
import { Empty } from '@/components/ui';

export default function Bookmarks() {
  const [posts, setPosts] = useState<PostCard[] | null>(null);
  useEffect(() => { api<PostCard[]>('/bookmarks', { requireAuth: true }).then(setPosts).catch(() => setPosts([])); }, []);
  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="mb-4 text-2xl font-bold">Saved posts</h1>
      {!posts ? <div className="card h-24 animate-pulse bg-slate-100" /> : posts.length ? (
        <div className="space-y-3">{posts.map((p) => <PostRow key={p.id} post={{ ...p, myVote: p.myVote ?? null }} />)}</div>
      ) : <Empty>Nothing saved yet. Use ☆ Save on any post.</Empty>}
    </div>
  );
}
