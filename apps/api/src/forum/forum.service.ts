import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { BanService, JobsService, NotifyService, SearchService } from '../common/common.module';
import { JwtUser, isMod } from '../auth/guards';
import { buildTree, excerpt, extractMentions, hotScore, slugify, toxicity, voteTransition, VoteKind } from '../common/logic';

const postCard = {
  author: { select: { id: true, name: true, handle: true, avatarUrl: true, role: true } },
  category: { select: { id: true, name: true, slug: true, color: true } },
  tags: { select: { name: true, slug: true } },
} satisfies Prisma.PostInclude;

@Injectable()
export class ForumService {
  constructor(
    private prisma: PrismaService,
    private notify: NotifyService,
    private search: SearchService,
    private jobs: JobsService,
    private bans: BanService,
  ) {}

  // ── feed ──────────────────────────────────────────────────────────────
  async list(q: { page?: number; sort?: 'hot' | 'new' | 'top'; category?: string; tag?: string; author?: string }, me?: JwtUser) {
    const take = 20;
    const page = Math.max(1, q.page ?? 1);
    const where: Prisma.PostWhereInput = {
      status: 'PUBLISHED',
      ...(q.category ? { category: { slug: q.category } } : {}),
      ...(q.tag ? { tags: { some: { slug: q.tag } } } : {}),
      ...(q.author ? { authorId: q.author } : {}),
    };
    const total = await this.prisma.post.count({ where });
    let posts;
    if ((q.sort ?? 'hot') === 'hot') {
      // rank a recent window in memory with the hot formula (pinned first)
      const pool = await this.prisma.post.findMany({ where, include: postCard, orderBy: { createdAt: 'desc' }, take: 500 });
      pool.sort((a, b) => Number(b.pinned) - Number(a.pinned) || hotScore(b.score, b.createdAt) - hotScore(a.score, a.createdAt));
      posts = pool.slice((page - 1) * take, page * take);
    } else {
      posts = await this.prisma.post.findMany({
        where,
        include: postCard,
        orderBy: q.sort === 'top' ? [{ score: 'desc' }, { createdAt: 'desc' }] : [{ pinned: 'desc' }, { createdAt: 'desc' }],
        skip: (page - 1) * take,
        take,
      });
    }
    const myVotes = me ? await this.prisma.vote.findMany({ where: { userId: me.sub, postId: { in: posts.map((p) => p.id) } } }) : [];
    return {
      page, pages: Math.max(1, Math.ceil(total / take)), total,
      items: posts.map(({ contentMd, ...p }) => ({ ...p, excerpt: excerpt(contentMd, 220), myVote: myVotes.find((v) => v.postId === p.id)?.type ?? null })),
    };
  }

  async get(id: string, me?: JwtUser) {
    const post = await this.prisma.post.findUnique({ where: { id }, include: postCard });
    if (!post || (post.status !== 'PUBLISHED' && post.authorId !== me?.sub && !isMod(me))) throw new NotFoundException('Post not found');
    const comments = await this.prisma.comment.findMany({
      where: { postId: id },
      include: { author: { select: { id: true, name: true, handle: true, avatarUrl: true, role: true } } },
      orderBy: { createdAt: 'asc' },
    });
    const [votes, bookmark] = me
      ? await Promise.all([
          this.prisma.vote.findMany({ where: { userId: me.sub, OR: [{ postId: id }, { commentId: { in: comments.map((c) => c.id) } }] } }),
          this.prisma.bookmark.findUnique({ where: { userId_postId: { userId: me.sub, postId: id } } }),
        ])
      : [[], null];
    const vote = (cid: string) => votes.find((v) => v.commentId === cid)?.type ?? null;
    const shaped = comments.map((c) => {
      const hidden = c.deletedAt || c.removed;
      return {
        ...c,
        contentMd: c.deletedAt ? '*[deleted]*' : c.removed ? '*[removed by a moderator]*' : c.contentMd,
        author: hidden ? null : c.author,
        myVote: vote(c.id),
      };
    });
    return { ...post, myVote: votes.find((v) => v.postId === id)?.type ?? null, bookmarked: !!bookmark, comments: buildTree(shaped) };
  }

  // ── posts ─────────────────────────────────────────────────────────────
  private tagsInput(names: string[] = []) {
    const clean = [...new Set(names.map((n) => n.trim().toLowerCase()).filter(Boolean))].slice(0, 5);
    return clean.map((name) => ({ where: { name }, create: { name, slug: slugify(name) } }));
  }

  async createPost(me: JwtUser, dto: { title: string; contentMd: string; categoryId: string; tags?: string[] }) {
    await this.bans.assertNotBanned(me.sub);
    if (!(await this.prisma.category.findUnique({ where: { id: dto.categoryId } }))) throw new BadRequestException('Unknown category');
    const tox = toxicity(`${dto.title}\n${dto.contentMd}`);
    const post = await this.prisma.post.create({
      data: {
        authorId: me.sub, categoryId: dto.categoryId, title: dto.title.trim(), contentMd: dto.contentMd, toxicity: tox.score,
        status: tox.action === 'hold' ? 'PENDING' : 'PUBLISHED',
        tags: { connectOrCreate: this.tagsInput(dto.tags) },
      },
      include: postCard,
    });
    if (tox.action !== 'allow') {
      await this.prisma.flag.create({ data: { targetPostId: post.id, reason: `auto: ${tox.labels.join(', ')} (score ${tox.score})` } });
    }
    if (post.status === 'PUBLISHED') {
      await this.search.sync(post.id);
      await this.notify.mentions(extractMentions(dto.contentMd), me.sub, { title: `@${me.handle} mentioned you in “${post.title}”`, body: excerpt(dto.contentMd, 120), url: `/post/${post.id}`, actor: me.handle });
      await this.jobs.emit('post.created', { id: post.id, title: post.title, author: me.handle, url: `/post/${post.id}` });
    }
    return { ...post, held: post.status === 'PENDING' };
  }

  private async ownPost(id: string, me: JwtUser) {
    const p = await this.prisma.post.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('Post not found');
    if (p.authorId !== me.sub && !isMod(me)) throw new ForbiddenException('Not your post');
    return p;
  }

  async updatePost(id: string, me: JwtUser, dto: { title?: string; contentMd?: string; tags?: string[] }) {
    await this.ownPost(id, me);
    const p = await this.prisma.post.update({
      where: { id },
      data: {
        ...(dto.title ? { title: dto.title.trim() } : {}),
        ...(dto.contentMd ? { contentMd: dto.contentMd } : {}),
        ...(dto.tags ? { tags: { set: [], connectOrCreate: this.tagsInput(dto.tags) } } : {}),
        editedAt: new Date(),
      },
    });
    await this.search.sync(id);
    return p;
  }

  async deletePost(id: string, me: JwtUser) {
    const p = await this.ownPost(id, me);
    await this.prisma.post.update({ where: { id }, data: { status: 'REMOVED' } });
    await this.search.sync(id);
    if (p.authorId !== me.sub) await this.prisma.modAction.create({ data: { actorId: me.sub, action: 'remove', targetId: id, note: 'post' } });
    return { ok: true };
  }

  async modPost(id: string, me: JwtUser, dto: { pinned?: boolean; locked?: boolean }) {
    const p = await this.prisma.post.update({ where: { id }, data: dto });
    await this.prisma.modAction.create({ data: { actorId: me.sub, action: dto.pinned !== undefined ? 'pin' : 'lock', targetId: id, note: JSON.stringify(dto) } });
    return p;
  }

  // ── comments ──────────────────────────────────────────────────────────
  async comment(me: JwtUser, dto: { postId: string; contentMd: string; parentId?: string }) {
    await this.bans.assertNotBanned(me.sub);
    const post = await this.prisma.post.findUnique({ where: { id: dto.postId } });
    if (!post || post.status !== 'PUBLISHED') throw new NotFoundException('Post not found');
    if (post.locked && !isMod(me)) throw new ForbiddenException('This thread is locked');
    const parent = dto.parentId ? await this.prisma.comment.findFirst({ where: { id: dto.parentId, postId: dto.postId } }) : null;
    if (dto.parentId && !parent) throw new BadRequestException('Reply target not found in this post');
    const tox = toxicity(dto.contentMd);
    const c = await this.prisma.comment.create({
      data: { postId: dto.postId, authorId: me.sub, contentMd: dto.contentMd, parentId: dto.parentId, toxicity: tox.score, removed: tox.action === 'hold' },
      include: { author: { select: { id: true, name: true, handle: true, avatarUrl: true, role: true } } },
    });
    await this.prisma.post.update({ where: { id: post.id }, data: { commentCount: { increment: 1 } } });
    if (tox.action !== 'allow') await this.prisma.flag.create({ data: { targetCommentId: c.id, reason: `auto: ${tox.labels.join(', ')} (score ${tox.score})` } });

    const url = `/post/${post.id}#c-${c.id}`;
    const body = excerpt(dto.contentMd, 120);
    // reply notifications: parent comment author, else post author
    const replyTo = parent?.authorId ?? post.authorId;
    await this.notify.send(replyTo, 'reply', { title: `@${me.handle} replied ${parent ? 'to your comment' : `on “${post.title}”`}`, body, url, actor: me.handle }, me.sub);
    await this.notify.mentions(extractMentions(dto.contentMd).filter((h) => h !== me.handle), me.sub, { title: `@${me.handle} mentioned you`, body, url, actor: me.handle });
    await this.jobs.emit('comment.created', { id: c.id, postId: post.id, author: me.handle, url });
    return { ...c, held: c.removed };
  }

  async editComment(id: string, me: JwtUser, contentMd: string) {
    const c = await this.prisma.comment.findUnique({ where: { id } });
    if (!c || c.deletedAt) throw new NotFoundException('Comment not found');
    if (c.authorId !== me.sub) throw new ForbiddenException('Not your comment');
    return this.prisma.comment.update({ where: { id }, data: { contentMd } });
  }

  async deleteComment(id: string, me: JwtUser) {
    const c = await this.prisma.comment.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Comment not found');
    if (c.authorId !== me.sub && !isMod(me)) throw new ForbiddenException('Not your comment');
    // soft delete keeps the thread structure for replies
    await this.prisma.comment.update({ where: { id }, data: c.authorId === me.sub ? { deletedAt: new Date() } : { removed: true } });
    return { ok: true };
  }

  // ── votes & bookmarks ─────────────────────────────────────────────────
  async vote(me: JwtUser, target: { postId?: string; commentId?: string }, clicked: VoteKind) {
    await this.bans.assertNotBanned(me.sub);
    const owner = target.postId
      ? (await this.prisma.post.findUnique({ where: { id: target.postId }, select: { authorId: true } }))?.authorId
      : (await this.prisma.comment.findUnique({ where: { id: target.commentId! }, select: { authorId: true } }))?.authorId;
    if (!owner) throw new NotFoundException('Nothing to vote on');
    if (owner === me.sub) throw new BadRequestException("You can't vote on your own content");

    const where = target.postId ? { userId_postId: { userId: me.sub, postId: target.postId } } : { userId_commentId: { userId: me.sub, commentId: target.commentId! } };
    return this.prisma.$transaction(async (tx) => {
      const prev = await tx.vote.findUnique({ where });
      const { next, delta } = voteTransition((prev?.type as VoteKind) ?? null, clicked);
      if (!next) await tx.vote.delete({ where });
      else if (prev) await tx.vote.update({ where, data: { type: next } });
      else await tx.vote.create({ data: { userId: me.sub, ...target, type: next } });
      const updated = target.postId
        ? await tx.post.update({ where: { id: target.postId }, data: { score: { increment: delta } }, select: { score: true } })
        : await tx.comment.update({ where: { id: target.commentId! }, data: { score: { increment: delta } }, select: { score: true } });
      if (delta) await tx.user.update({ where: { id: owner }, data: { karma: { increment: delta } } });
      return { score: updated.score, myVote: next };
    });
  }

  async toggleBookmark(me: JwtUser, postId: string) {
    const key = { userId_postId: { userId: me.sub, postId } };
    if (await this.prisma.bookmark.findUnique({ where: key })) {
      await this.prisma.bookmark.delete({ where: key });
      return { bookmarked: false };
    }
    await this.prisma.bookmark.create({ data: { userId: me.sub, postId } });
    return { bookmarked: true };
  }

  async bookmarks(me: JwtUser) {
    const rows = await this.prisma.bookmark.findMany({ where: { userId: me.sub, post: { status: 'PUBLISHED' } }, include: { post: { include: postCard } }, orderBy: { createdAt: 'desc' } });
    return rows.map((r) => ({ ...r.post, excerpt: excerpt(r.post.contentMd, 200), contentMd: undefined }));
  }
}
