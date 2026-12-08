import { ForbiddenException, Global, Injectable, Logger, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import Redis from 'ioredis';
import { Queue, Worker } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import { excerpt, webhookSignature } from './logic';

/**
 * Redis pub/sub bridge to the websocket gateway: the API publishes, apps/ws relays to sockets.
 * Channel "agora:events" carries { type, to?: userId, room?: roomId, data }.
 */
@Injectable()
export class EventsService implements OnModuleDestroy {
  private log = new Logger('Events');
  private redis = new Redis({ host: process.env.REDIS_HOST ?? 'localhost', port: Number(process.env.REDIS_PORT ?? 6379), lazyConnect: true, maxRetriesPerRequest: 1 });

  async publish(type: string, payload: { to?: string; room?: string; data: unknown }) {
    try {
      if (this.redis.status === 'wait') await this.redis.connect();
      await this.redis.publish('agora:events', JSON.stringify({ type, ...payload }));
    } catch (e) {
      this.log.warn(`publish ${type} failed: ${(e as Error).message}`); // realtime is best-effort; data is in Postgres
    }
  }
  async onModuleDestroy() {
    this.redis.disconnect();
  }
}

export interface NotifyPayload { title: string; body?: string; url?: string; actor?: string }

@Injectable()
export class NotifyService {
  constructor(private prisma: PrismaService, private events: EventsService) {}

  /** Persist + push live to the user's sockets (room "user:<id>"). Never notifies yourself. */
  async send(userId: string, kind: string, payload: NotifyPayload, actorId?: string) {
    if (actorId && actorId === userId) return;
    const n = await this.prisma.notification.create({ data: { userId, kind, payload: payload as unknown as Prisma.InputJsonValue } });
    await this.events.publish('notify:new', { to: userId, data: n });
    return n;
  }

  async mentions(handles: string[], actorId: string, payload: NotifyPayload) {
    if (!handles.length) return;
    const users = await this.prisma.user.findMany({ where: { handle: { in: handles } }, select: { id: true } });
    await Promise.all(users.map((u) => this.send(u.id, 'mention', payload, actorId)));
  }
}

/** Throws if the user is currently banned (checked on every write). */
@Injectable()
export class BanService {
  constructor(private prisma: PrismaService) {}
  async assertNotBanned(userId: string) {
    const u = await this.prisma.user.findUnique({ where: { id: userId }, select: { bannedUntil: true } });
    if (u?.bannedUntil && u.bannedUntil > new Date()) throw new ForbiddenException(`You are banned until ${u.bannedUntil.toISOString().slice(0, 10)}`);
  }
}

/** Meilisearch over REST with a Postgres fallback so search never goes down. */
@Injectable()
export class SearchService implements OnModuleInit {
  private log = new Logger('Search');
  private host = process.env.MEILI_HOST;
  private key = process.env.MEILI_MASTER_KEY;

  constructor(private prisma: PrismaService) {}

  onModuleInit() {
    if (!this.host) return;
    (async () => {
      for (let i = 0; i < 20; i++) {
        try {
          await this.meili('/indexes', 'POST', { uid: 'posts', primaryKey: 'id' }).catch(() => undefined);
          await this.meili('/indexes/posts/settings', 'PATCH', {
            searchableAttributes: ['title', 'tags', 'body', 'author', 'category'],
            filterableAttributes: ['category', 'tags'],
            sortableAttributes: ['score', 'createdAt'],
          });
          this.log.log(`meilisearch ready (${await this.reindex()} posts indexed)`);
          return;
        } catch {
          await new Promise((r) => setTimeout(r, 3000));
        }
      }
      this.log.warn('meilisearch unreachable; using the Postgres fallback');
    })();
  }

  private async meili(path: string, method = 'GET', body?: unknown) {
    const r = await fetch(`${this.host}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(this.key ? { Authorization: `Bearer ${this.key}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) throw new Error(`meili ${r.status}`);
    return r.json();
  }

  private async docs(ids?: string[]) {
    const posts = await this.prisma.post.findMany({
      where: { status: 'PUBLISHED', ...(ids ? { id: { in: ids } } : {}) },
      include: { author: { select: { name: true, handle: true } }, category: { select: { name: true, slug: true } }, tags: { select: { name: true } } },
    });
    return posts.map((p) => ({
      id: p.id, title: p.title, body: excerpt(p.contentMd, 2000), author: p.author.handle, category: p.category.slug,
      categoryName: p.category.name, tags: p.tags.map((t) => t.name), score: p.score, comments: p.commentCount, createdAt: p.createdAt.getTime(),
    }));
  }

  async reindex() {
    const d = await this.docs();
    if (this.host && d.length) await this.meili('/indexes/posts/documents', 'POST', d);
    return d.length;
  }

  async sync(postId: string) {
    if (!this.host) return;
    try {
      const [d] = await this.docs([postId]);
      if (d) await this.meili('/indexes/posts/documents', 'POST', [d]);
      else await this.meili(`/indexes/posts/documents/${postId}`, 'DELETE');
    } catch (e) {
      this.log.warn(`sync failed: ${(e as Error).message}`);
    }
  }

  async posts(q: string, opts: { category?: string; tag?: string; limit?: number } = {}) {
    const limit = Math.min(opts.limit ?? 25, 50);
    if (this.host) {
      try {
        const filter = [opts.category && `category = ${JSON.stringify(opts.category)}`, opts.tag && `tags = ${JSON.stringify(opts.tag)}`].filter(Boolean);
        const r = await this.meili('/indexes/posts/search', 'POST', { q, filter, limit, attributesToHighlight: ['title', 'body'], highlightPreTag: '<mark>', highlightPostTag: '</mark>', attributesToCrop: ['body'], cropLength: 30 });
        return { engine: 'meilisearch', hits: r.hits, total: r.estimatedTotalHits ?? r.hits.length };
      } catch (e) {
        this.log.warn(`meili search failed: ${(e as Error).message}`);
      }
    }
    const contains = { contains: q, mode: 'insensitive' as const };
    const rows = await this.prisma.post.findMany({
      where: {
        status: 'PUBLISHED',
        ...(opts.category ? { category: { slug: opts.category } } : {}),
        ...(opts.tag ? { tags: { some: { name: opts.tag } } } : {}),
        ...(q ? { OR: [{ title: contains }, { contentMd: contains }, { tags: { some: { name: contains } } }] } : {}),
      },
      select: { id: true },
      orderBy: { score: 'desc' },
      take: limit,
    });
    const hits = await this.docs(rows.map((r) => r.id));
    return { engine: 'postgres', hits, total: hits.length };
  }
}

/**
 * BullMQ queues: webhook deliveries (retried with backoff, HMAC-signed) and the 09:00 daily digest.
 * Falls back to direct delivery when Redis is unavailable.
 */
@Injectable()
export class JobsService implements OnModuleInit, OnModuleDestroy {
  private log = new Logger('Jobs');
  private conn = { host: process.env.REDIS_HOST ?? 'localhost', port: Number(process.env.REDIS_PORT ?? 6379), maxRetriesPerRequest: null };
  private hooks?: Queue;
  private daily?: Queue;
  private workers: Worker[] = [];

  constructor(private prisma: PrismaService, private notify: NotifyService) {}

  async onModuleInit() {
    try {
      this.hooks = new Queue('webhooks', { connection: this.conn });
      this.daily = new Queue('digest', { connection: this.conn });
      await this.daily.add('daily', {}, { repeat: { pattern: '0 9 * * *', tz: process.env.DIGEST_TZ ?? 'Asia/Kolkata' }, jobId: 'daily-digest', removeOnComplete: 20 });
      this.workers.push(new Worker('webhooks', (job) => this.deliver(job.data.webhookId, job.data.event, job.data.body), { connection: this.conn }));
      this.workers.push(new Worker('digest', () => this.digest(), { connection: this.conn }));
      this.workers.forEach((w) => w.on('failed', (j, e) => this.log.warn(`job ${j?.name} failed: ${e.message}`)));
      this.log.log('queues ready: webhooks, digest (09:00 daily)');
    } catch (e) {
      this.log.warn(`Redis unavailable (${(e as Error).message}); webhooks will be sent inline`);
    }
  }

  async onModuleDestroy() {
    await Promise.all(this.workers.map((w) => w.close()));
    await this.hooks?.close();
    await this.daily?.close();
  }

  /** Fan an event out to every active webhook subscribed to it. */
  async emit(event: string, data: unknown) {
    const hooks = await this.prisma.webhook.findMany({ where: { active: true, events: { has: event } } });
    const body = JSON.stringify({ event, data, sentAt: new Date().toISOString() });
    for (const h of hooks) {
      if (this.hooks) await this.hooks.add('deliver', { webhookId: h.id, event, body }, { attempts: 4, backoff: { type: 'exponential', delay: 5000 }, removeOnComplete: 100, removeOnFail: 100 });
      else this.deliver(h.id, event, body).catch(() => undefined);
    }
  }

  async deliver(webhookId: string, event: string, body: string) {
    const h = await this.prisma.webhook.findUnique({ where: { id: webhookId } });
    if (!h || !h.active) return;
    let status: number | null = null;
    let error: string | null = null;
    try {
      const r = await fetch(h.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Agora-Event': event, 'X-Agora-Signature': webhookSignature(body, h.secret) },
        body,
        signal: AbortSignal.timeout(8000),
      });
      status = r.status;
      if (!r.ok) error = `HTTP ${r.status}`;
    } catch (e) {
      error = (e as Error).message;
    }
    await this.prisma.webhookDelivery.create({ data: { webhookId, event, status, ok: !error, error } });
    if (error) throw new Error(error); // let BullMQ retry
  }

  /** Yesterday's top posts → one digest notification per member who was active in the last 30 days. */
  async digest() {
    const since = new Date(Date.now() - 86_400_000);
    const top = await this.prisma.post.findMany({ where: { status: 'PUBLISHED', createdAt: { gte: since } }, orderBy: [{ score: 'desc' }, { commentCount: 'desc' }], take: 3, select: { id: true, title: true, score: true } });
    if (!top.length) return { sent: 0 };
    const active = new Date(Date.now() - 30 * 86_400_000);
    const users = await this.prisma.user.findMany({
      where: { OR: [{ posts: { some: { createdAt: { gte: active } } } }, { comments: { some: { createdAt: { gte: active } } } }, { messages: { some: { createdAt: { gte: active } } } }] },
      select: { id: true },
    });
    const body = top.map((p, i) => `${i + 1}. ${p.title} (${p.score} pts)`).join(' · ');
    for (const u of users) await this.notify.send(u.id, 'digest', { title: 'Yesterday on Agora', body, url: `/post/${top[0].id}` });
    this.log.log(`digest sent to ${users.length} users`);
    return { sent: users.length };
  }
}

@Global()
@Module({
  providers: [EventsService, NotifyService, BanService, SearchService, JobsService],
  exports: [EventsService, NotifyService, BanService, SearchService, JobsService],
})
export class CommonModule {}
