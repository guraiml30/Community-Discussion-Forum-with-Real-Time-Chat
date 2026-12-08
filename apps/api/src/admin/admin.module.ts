import { BadRequestException, Body, Controller, Delete, Get, Injectable, Module, NotFoundException, Param, Patch, Post, Query, Res, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsIn, IsInt, IsOptional, IsString, IsUrl, Max, MaxLength, Min, MinLength } from 'class-validator';
import type { Response } from 'express';
import { createReadStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { CurrentUser, JwtGuard, JwtUser, MinRole } from '../auth/guards';
import { PrismaService } from '../prisma/prisma.service';
import { JobsService, NotifyService, SearchService } from '../common/common.module';
import { signPath, verifyPath } from '../common/logic';

// ── moderation ─────────────────────────────────────────────────────────────
class FlagDto {
  @IsOptional() @IsString() postId?: string;
  @IsOptional() @IsString() commentId?: string;
  @IsOptional() @IsString() messageId?: string;
  @IsString() @MinLength(3) @MaxLength(300) reason: string;
}
class ResolveDto { @IsIn(['APPROVED', 'REJECTED']) status: 'APPROVED' | 'REJECTED' }
class BanDto {
  @Type(() => Number) @IsInt() @Min(0) @Max(3650) days: number; // 0 = unban
  @IsOptional() @IsString() @MaxLength(200) note?: string;
}
class RoleDto { @IsIn(['ADMIN', 'MOD', 'MEMBER']) role: 'ADMIN' | 'MOD' | 'MEMBER' }

@Injectable()
export class ModerationService {
  constructor(private prisma: PrismaService, private search: SearchService, private notify: NotifyService) {}

  async flag(me: JwtUser, dto: FlagDto) {
    const n = [dto.postId, dto.commentId, dto.messageId].filter(Boolean).length;
    if (n !== 1) throw new BadRequestException('Flag exactly one of postId, commentId or messageId');
    const dup = await this.prisma.flag.findFirst({ where: { reporterId: me.sub, status: 'PENDING', targetPostId: dto.postId, targetCommentId: dto.commentId, targetMessageId: dto.messageId } });
    if (dup) return dup;
    return this.prisma.flag.create({ data: { reporterId: me.sub, reason: dto.reason, targetPostId: dto.postId, targetCommentId: dto.commentId, targetMessageId: dto.messageId } });
  }

  queue(status: 'PENDING' | 'APPROVED' | 'REJECTED' = 'PENDING') {
    return this.prisma.flag.findMany({
      where: { status },
      include: {
        reporter: { select: { handle: true } },
        post: { select: { id: true, title: true, contentMd: true, status: true, toxicity: true, author: { select: { id: true, handle: true, bannedUntil: true } } } },
        comment: { select: { id: true, postId: true, contentMd: true, removed: true, toxicity: true, author: { select: { id: true, handle: true, bannedUntil: true } } } },
        message: { select: { id: true, roomId: true, text: true, removed: true, author: { select: { id: true, handle: true, bannedUntil: true } } } },
      },
      orderBy: { createdAt: status === 'PENDING' ? 'asc' : 'desc' },
      take: 100,
    });
  }

  /**
   * APPROVED = the flag is upheld → content removed.
   * REJECTED = flag dismissed → content (re)published (this also releases posts held by the auto-filter).
   */
  async resolve(me: JwtUser, id: string, status: 'APPROVED' | 'REJECTED') {
    const f = await this.prisma.flag.findUnique({ where: { id } });
    if (!f) throw new NotFoundException('Flag not found');
    const remove = status === 'APPROVED';
    if (f.targetPostId) {
      const p = await this.prisma.post.update({ where: { id: f.targetPostId }, data: { status: remove ? 'REMOVED' : 'PUBLISHED' } });
      await this.search.sync(p.id);
      if (remove) await this.notify.send(p.authorId, 'mod', { title: 'A moderator removed your post', body: p.title, url: '/' });
    }
    if (f.targetCommentId) await this.prisma.comment.update({ where: { id: f.targetCommentId }, data: { removed: remove } });
    if (f.targetMessageId) await this.prisma.message.update({ where: { id: f.targetMessageId }, data: { removed: remove } });
    // resolving one flag resolves every pending flag on the same target
    await this.prisma.flag.updateMany({
      where: { status: 'PENDING', targetPostId: f.targetPostId, targetCommentId: f.targetCommentId, targetMessageId: f.targetMessageId },
      data: { status, resolvedById: me.sub, resolvedAt: new Date() },
    });
    await this.prisma.modAction.create({ data: { actorId: me.sub, action: remove ? 'approve' : 'reject', targetId: f.targetPostId ?? f.targetCommentId ?? f.targetMessageId ?? id, note: f.reason } });
    return { ok: true };
  }

  async ban(me: JwtUser, userId: string, dto: BanDto) {
    const target = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!target) throw new NotFoundException('User not found');
    if (target.role === 'ADMIN') throw new BadRequestException("Admins can't be banned");
    const until = dto.days ? new Date(Date.now() + dto.days * 86_400_000) : null;
    await this.prisma.user.update({ where: { id: userId }, data: { bannedUntil: until } });
    await this.prisma.modAction.create({ data: { actorId: me.sub, action: until ? 'ban' : 'unban', targetId: userId, note: dto.note ?? (until ? `${dto.days} days` : undefined) } });
    return { bannedUntil: until };
  }

  async setRole(me: JwtUser, userId: string, role: RoleDto['role']) {
    if (userId === me.sub) throw new BadRequestException("You can't change your own role");
    const u = await this.prisma.user.update({ where: { id: userId }, data: { role }, select: { id: true, role: true } });
    await this.prisma.modAction.create({ data: { actorId: me.sub, action: 'role', targetId: userId, note: role } });
    return u;
  }

  async log() {
    const rows = await this.prisma.modAction.findMany({ orderBy: { createdAt: 'desc' }, take: 50 });
    const actors = await this.prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.actorId))] } }, select: { id: true, handle: true } });
    return rows.map((r) => ({ ...r, actor: actors.find((a) => a.id === r.actorId)?.handle ?? '?' }));
  }

  async stats() {
    const [pending, users, posts, banned] = await Promise.all([
      this.prisma.flag.count({ where: { status: 'PENDING' } }),
      this.prisma.user.count(),
      this.prisma.post.count({ where: { status: 'PUBLISHED' } }),
      this.prisma.user.count({ where: { bannedUntil: { gt: new Date() } } }),
    ]);
    return { pending, users, posts, banned };
  }
}

@Controller('moderation')
@UseGuards(JwtGuard)
export class ModerationController {
  constructor(private mod: ModerationService, private prisma: PrismaService) {}

  @Post('flag') flag(@CurrentUser() me: JwtUser, @Body() dto: FlagDto) { return this.mod.flag(me, dto); }
  @Get('queue') @MinRole('MOD') queue(@Query('status') status?: 'PENDING' | 'APPROVED' | 'REJECTED') { return this.mod.queue(status); }
  @Post('resolve/:id') @MinRole('MOD') resolve(@CurrentUser() me: JwtUser, @Param('id') id: string, @Body() dto: ResolveDto) { return this.mod.resolve(me, id, dto.status); }
  @Post('users/:id/ban') @MinRole('MOD') ban(@CurrentUser() me: JwtUser, @Param('id') id: string, @Body() dto: BanDto) { return this.mod.ban(me, id, dto); }
  @Patch('users/:id/role') @MinRole('ADMIN') role(@CurrentUser() me: JwtUser, @Param('id') id: string, @Body() dto: RoleDto) { return this.mod.setRole(me, id, dto.role); }
  @Get('log') @MinRole('MOD') log() { return this.mod.log(); }
  @Get('stats') @MinRole('MOD') stats() { return this.mod.stats(); }
  @Get('users') @MinRole('MOD')
  users() {
    return this.prisma.user.findMany({ select: { id: true, name: true, handle: true, email: true, role: true, karma: true, bannedUntil: true, createdAt: true }, orderBy: { createdAt: 'asc' }, take: 200 });
  }
}

// ── notifications ──────────────────────────────────────────────────────────
@Controller('notify')
@UseGuards(JwtGuard)
export class NotifyController {
  constructor(private prisma: PrismaService) {}

  @Get()
  async list(@CurrentUser() me: JwtUser) {
    const [items, unread] = await Promise.all([
      this.prisma.notification.findMany({ where: { userId: me.sub }, orderBy: { createdAt: 'desc' }, take: 40 }),
      this.prisma.notification.count({ where: { userId: me.sub, seen: false } }),
    ]);
    return { items, unread };
  }

  @Post('seen')
  async seen(@CurrentUser() me: JwtUser) {
    return { updated: (await this.prisma.notification.updateMany({ where: { userId: me.sub, seen: false }, data: { seen: true } })).count };
  }
}

// ── webhooks (admin) ───────────────────────────────────────────────────────
export const EVENTS = ['post.created', 'comment.created', 'message.created'];
class WebhookDto {
  @IsUrl({ require_tld: false, protocols: ['http', 'https'] }) url: string;
  @IsArray() @ArrayMinSize(1) @IsIn(EVENTS, { each: true }) events: string[];
}

@Controller('webhooks')
@UseGuards(JwtGuard)
@MinRole('ADMIN')
export class WebhooksController {
  constructor(private prisma: PrismaService, private jobs: JobsService) {}

  @Get()
  list() {
    return this.prisma.webhook.findMany({ include: { deliveries: { orderBy: { createdAt: 'desc' }, take: 5 } }, orderBy: { createdAt: 'desc' } });
  }

  /** Returns the signing secret once; receivers verify X-Agora-Signature = sha256=HMAC(body, secret). */
  @Post()
  register(@Body() dto: WebhookDto) {
    return this.prisma.webhook.create({ data: { url: dto.url, events: dto.events, secret: randomBytes(24).toString('hex') } });
  }

  @Post(':id/test')
  async test(@Param('id') id: string) {
    await this.jobs.deliver(id, 'ping', JSON.stringify({ event: 'ping', sentAt: new Date().toISOString() })).catch(() => undefined);
    return this.prisma.webhookDelivery.findFirst({ where: { webhookId: id }, orderBy: { createdAt: 'desc' } });
  }

  @Delete(':id')
  async remove(@Param('id') id: string) {
    await this.prisma.webhook.delete({ where: { id } });
    return { ok: true };
  }

  @Get('events') events() { return EVENTS; }
}

// ── jobs (admin) ───────────────────────────────────────────────────────────
@Controller('jobs')
@UseGuards(JwtGuard)
@MinRole('ADMIN')
export class JobsController {
  constructor(private jobs: JobsService, private search: SearchService) {}
  @Post('digest') digest() { return this.jobs.digest(); }
  @Post('reindex') async reindex() { return { indexed: await this.search.reindex() }; }
}

// ── search ─────────────────────────────────────────────────────────────────
@Controller('search')
export class SearchController {
  constructor(private search: SearchService, private prisma: PrismaService) {}

  @Get()
  async all(@Query('q') q = '', @Query('category') category?: string, @Query('tag') tag?: string) {
    const contains = { contains: q.replace(/^@/, ''), mode: 'insensitive' as const };
    const [posts, users] = await Promise.all([
      this.search.posts(q.trim(), { category, tag }),
      q.trim() ? this.prisma.user.findMany({ where: { OR: [{ handle: contains }, { name: contains }] }, select: { id: true, name: true, handle: true, karma: true, role: true }, take: 6 }) : [],
    ]);
    return { ...posts, users };
  }

  /** Spec path */
  @Get('posts') posts(@Query('q') q = '') { return this.search.posts(q.trim()); }
}

// ── files: local volume + signed URLs (replaces S3/MinIO) ──────────────────
const ALLOWED = /^(image\/(png|jpe?g|gif|webp)|application\/pdf|text\/plain)$/;
const SECRET = () => process.env.FILE_SIGNING_SECRET ?? process.env.JWT_SECRET ?? 'agora-dev-secret';

@Controller('files')
export class FilesController {
  private dir = path.resolve(process.env.UPLOAD_DIR ?? '/data/uploads');
  constructor(private prisma: PrismaService) {}

  @Post()
  @UseGuards(JwtGuard)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }))
  async upload(@CurrentUser() me: JwtUser, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException('No file (max 5 MB)');
    if (!ALLOWED.test(file.mimetype)) throw new BadRequestException('Only PNG/JPG/GIF/WEBP images, PDF or TXT files');
    const ext = path.extname(file.originalname).replace(/[^.a-z0-9]/gi, '').slice(0, 6);
    const key = `${me.sub}/${randomUUID()}${ext}`;
    await mkdir(path.join(this.dir, me.sub), { recursive: true });
    await writeFile(path.join(this.dir, key), file.buffer);
    const up = await this.prisma.upload.create({ data: { userId: me.sub, key, filename: file.originalname.slice(0, 200), mimeType: file.mimetype, size: file.size } });
    // long-lived signed link (embedded in posts/messages); anyone with the link can view, nobody can guess it
    const { exp, sig } = signPath(key, SECRET(), 3650 * 86_400);
    return { id: up.id, url: `/api/files/${up.id}?exp=${exp}&sig=${sig}`, filename: up.filename, mimeType: up.mimeType, isImage: up.mimeType.startsWith('image/') };
  }

  @Get(':id')
  async download(@Param('id') id: string, @Query('exp') exp: string, @Query('sig') sig: string, @Res() res: Response) {
    const up = await this.prisma.upload.findUnique({ where: { id } });
    if (!up || !verifyPath(up.key, Number(exp), sig, SECRET())) return res.status(403).json({ message: 'Invalid or expired link' });
    res.setHeader('Content-Type', up.mimeType);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!up.mimeType.startsWith('image/')) res.setHeader('Content-Disposition', `attachment; filename="${up.filename.replace(/"/g, '')}"`);
    createReadStream(path.join(this.dir, up.key)).on('error', () => res.status(404).end()).pipe(res);
  }
}

@Module({
  controllers: [ModerationController, NotifyController, WebhooksController, JobsController, SearchController, FilesController],
  providers: [ModerationService],
})
export class AdminModule {}
