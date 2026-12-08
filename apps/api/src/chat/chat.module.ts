import { BadRequestException, Body, Controller, ForbiddenException, Get, Injectable, Module, NotFoundException, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import Redis from 'ioredis';
import { SkipThrottle } from '@nestjs/throttler';
import { CurrentUser, InternalGuard, JwtGuard, JwtUser } from '../auth/guards';
import { PrismaService } from '../prisma/prisma.service';
import { BanService, EventsService, JobsService, NotifyService } from '../common/common.module';
import { dmKey, excerpt, extractMentions, slugify, toxicity } from '../common/logic';

class ChannelDto {
  @IsString() @MinLength(2) @MaxLength(40) name: string;
  @IsOptional() @IsString() @MaxLength(200) topic?: string;
}
class DmDto { @IsString() userId: string }
class MessageDto {
  @IsOptional() @IsString() @MaxLength(4000) text?: string;
  @IsOptional() @IsString() @MaxLength(500) fileUrl?: string;
  @IsOptional() @IsString() @MaxLength(200) fileName?: string;
  @IsOptional() @IsIn(['TEXT', 'IMAGE', 'FILE']) type?: 'TEXT' | 'IMAGE' | 'FILE';
}
class InternalMessageDto extends MessageDto { @IsString() userId: string }
class HistoryQuery {
  @IsOptional() @IsString() before?: string; // ISO timestamp cursor
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
}

const author = { select: { id: true, name: true, handle: true, avatarUrl: true, role: true } };

@Injectable()
export class ChatService {
  // presence lives in Redis (maintained by apps/ws); read it here for member lists
  private redis = new Redis({ host: process.env.REDIS_HOST ?? 'localhost', port: Number(process.env.REDIS_PORT ?? 6379), lazyConnect: true, maxRetriesPerRequest: 1 });

  constructor(private prisma: PrismaService, private events: EventsService, private notify: NotifyService, private jobs: JobsService, private bans: BanService) {}

  async online(): Promise<Set<string>> {
    try {
      if (this.redis.status === 'wait') await this.redis.connect();
      return new Set(await this.redis.smembers('presence:online'));
    } catch {
      return new Set();
    }
  }

  async member(roomId: string, userId: string) {
    return this.prisma.roomMember.findUnique({ where: { roomId_userId: { roomId, userId } } });
  }

  /** Channels are public: reading/joining is allowed for everyone; DMs only for their two members. */
  async access(roomId: string, userId: string) {
    const room = await this.prisma.room.findUnique({ where: { id: roomId } });
    if (!room) throw new NotFoundException('Room not found');
    let m = await this.member(roomId, userId);
    if (!m && room.kind === 'CHANNEL') m = await this.prisma.roomMember.create({ data: { roomId, userId } });
    if (!m) throw new ForbiddenException('Not a member of this conversation');
    return { room, member: m };
  }

  async rooms(userId: string) {
    const [channels, mine] = await Promise.all([
      this.prisma.room.findMany({ where: { kind: 'CHANNEL' }, orderBy: { createdAt: 'asc' }, include: { _count: { select: { members: true } } } }),
      this.prisma.roomMember.findMany({ where: { userId }, include: { room: { include: { members: { include: { user: author } } } } } }),
    ]);
    const online = await this.online();
    const memberOf = new Map(mine.map((m) => [m.roomId, m]));
    const unread = async (roomId: string) => {
      const m = memberOf.get(roomId);
      return m ? this.prisma.message.count({ where: { roomId, createdAt: { gt: m.lastReadAt }, authorId: { not: userId } } }) : 0;
    };
    const last = (roomId: string) => this.prisma.message.findFirst({ where: { roomId, removed: false }, orderBy: { createdAt: 'desc' }, include: { author: author } });
    return {
      channels: await Promise.all(channels.map(async (c) => ({ id: c.id, name: c.name, slug: c.slug, topic: c.topic, members: c._count.members, joined: memberOf.has(c.id), unread: await unread(c.id) }))),
      dms: await Promise.all(
        mine.filter((m) => m.room.kind === 'DM').map(async (m) => {
          const other = m.room.members.find((x) => x.userId !== userId)?.user;
          const l = await last(m.roomId);
          return { id: m.roomId, other, online: other ? online.has(other.id) : false, unread: await unread(m.roomId), last: l ? { text: l.text ?? l.fileName ?? '📎', at: l.createdAt } : null };
        }),
      ),
    };
  }

  async createChannel(me: JwtUser, dto: ChannelDto) {
    const slug = slugify(dto.name);
    if (await this.prisma.room.findUnique({ where: { slug } })) throw new BadRequestException('A channel with that name exists');
    const room = await this.prisma.room.create({ data: { kind: 'CHANNEL', name: dto.name, slug, topic: dto.topic, createdById: me.sub, members: { create: { userId: me.sub } } } });
    await this.events.publish('room:created', { data: { id: room.id, name: room.name, slug } });
    return room;
  }

  async dm(me: JwtUser, otherId: string) {
    if (otherId === me.sub) throw new BadRequestException("You can't DM yourself");
    if (!(await this.prisma.user.findUnique({ where: { id: otherId } }))) throw new NotFoundException('User not found');
    const key = dmKey(me.sub, otherId);
    return this.prisma.room.upsert({
      where: { dmKey: key },
      update: {},
      create: { kind: 'DM', dmKey: key, members: { create: [{ userId: me.sub }, { userId: otherId }] } },
    });
  }

  async history(roomId: string, userId: string, q: HistoryQuery) {
    const { room } = await this.access(roomId, userId);
    const limit = q.limit ?? 50;
    const rows = await this.prisma.message.findMany({
      where: { roomId, ...(q.before ? { createdAt: { lt: new Date(q.before) } } : {}) },
      include: { author: author },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    const online = await this.online();
    const members = await this.prisma.roomMember.findMany({ where: { roomId }, include: { user: author }, take: 200 });
    return {
      room: { id: room.id, kind: room.kind, name: room.name, slug: room.slug, topic: room.topic },
      messages: rows.reverse().map((m) => (m.removed ? { ...m, text: '[removed by a moderator]', fileUrl: null } : m)),
      hasMore: rows.length === limit,
      members: members.map((m) => ({ ...m.user, online: online.has(m.userId) })).sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name)),
    };
  }

  async markRead(roomId: string, userId: string) {
    await this.prisma.roomMember.updateMany({ where: { roomId, userId }, data: { lastReadAt: new Date() } });
    return { ok: true };
  }

  /** Single write path for chat (REST and the websocket gateway both land here). */
  async post(userId: string, roomId: string, dto: MessageDto) {
    await this.bans.assertNotBanned(userId);
    const text = dto.text?.trim();
    if (!text && !dto.fileUrl) throw new BadRequestException('Empty message');
    const { room } = await this.access(roomId, userId);
    const tox = text ? toxicity(text) : { score: 0, labels: [], action: 'allow' as const };
    const msg = await this.prisma.message.create({
      data: { roomId, authorId: userId, text, fileUrl: dto.fileUrl, fileName: dto.fileName, type: dto.type ?? (dto.fileUrl ? 'FILE' : 'TEXT'), removed: tox.action === 'hold' },
      include: { author: author },
    });
    if (tox.action !== 'allow') await this.prisma.flag.create({ data: { targetMessageId: msg.id, reason: `auto: ${tox.labels.join(', ')} (score ${tox.score})` } });
    await this.prisma.roomMember.updateMany({ where: { roomId, userId }, data: { lastReadAt: msg.createdAt } });

    const shown = msg.removed ? { ...msg, text: '[held for moderation]', fileUrl: null } : msg;
    await this.events.publish('message:new', { room: roomId, data: shown });

    if (!msg.removed) {
      const handle = msg.author.handle;
      const url = `/chat?room=${roomId}`;
      if (room.kind === 'DM') {
        const other = await this.prisma.roomMember.findFirst({ where: { roomId, userId: { not: userId } } });
        if (other) await this.notify.send(other.userId, 'dm', { title: `New message from @${handle}`, body: excerpt(text ?? dto.fileName ?? 'sent a file', 100), url, actor: handle }, userId);
      } else if (text) {
        await this.notify.mentions(extractMentions(text), userId, { title: `@${handle} mentioned you in #${room.slug}`, body: excerpt(text, 100), url, actor: handle });
      }
      await this.jobs.emit('message.created', { id: msg.id, roomId, room: room.slug ?? 'dm', author: handle });
    }
    return shown;
  }
}

@Controller('chat')
@UseGuards(JwtGuard)
export class ChatController {
  constructor(private chat: ChatService) {}

  @Get('rooms') rooms(@CurrentUser() me: JwtUser) { return this.chat.rooms(me.sub); }
  /** Snapshot of who is online right now (live changes arrive as presence:update events). */
  @Get('online') async online() { return [...(await this.chat.online())]; }
  @Post('channels') channel(@CurrentUser() me: JwtUser, @Body() dto: ChannelDto) { return this.chat.createChannel(me, dto); }
  @Post('dm') dm(@CurrentUser() me: JwtUser, @Body() dto: DmDto) { return this.chat.dm(me, dto.userId); }
  @Post('rooms/:id/join') async join(@CurrentUser() me: JwtUser, @Param('id') id: string) { await this.chat.access(id, me.sub); return { ok: true }; }
  @Get('rooms/:id/messages') history(@CurrentUser() me: JwtUser, @Param('id') id: string, @Query() q: HistoryQuery) { return this.chat.history(id, me.sub, q); }
  @Post('rooms/:id/messages') send(@CurrentUser() me: JwtUser, @Param('id') id: string, @Body() dto: MessageDto) { return this.chat.post(me.sub, id, dto); }
  @Post('rooms/:id/read') read(@CurrentUser() me: JwtUser, @Param('id') id: string) { return this.chat.markRead(id, me.sub); }
}

/** Called by apps/ws (shared secret), never by browsers. The gateway rate-limits each socket itself. */
@SkipThrottle()
@Controller('internal')
@UseGuards(InternalGuard)
export class InternalController {
  constructor(private chat: ChatService) {}

  @Get('rooms/:id/access')
  async access(@Param('id') id: string, @Query('userId') userId: string) {
    const { room } = await this.chat.access(id, userId);
    return { ok: true, kind: room.kind };
  }

  @Post('rooms/:id/messages')
  send(@Param('id') id: string, @Body() dto: InternalMessageDto) {
    return this.chat.post(dto.userId, id, dto);
  }
}

@Module({ controllers: [ChatController, InternalController], providers: [ChatService], exports: [ChatService] })
export class ChatModule {}
