import { Body, Controller, Delete, Get, Module, NotFoundException, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { CurrentUser, JwtGuard, JwtUser, MinRole, OptionalJwtGuard } from '../auth/guards';
import { PrismaService } from '../prisma/prisma.service';
import { publicUser } from '../auth/auth.module';
import { ForumService } from './forum.service';
import { slugify } from '../common/logic';

class ListQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) page?: number;
  @IsOptional() @IsIn(['hot', 'new', 'top']) sort?: 'hot' | 'new' | 'top';
  @IsOptional() @IsString() category?: string;
  @IsOptional() @IsString() tag?: string;
  @IsOptional() @IsString() author?: string;
}
class PostDto {
  @IsString() @MinLength(5) @MaxLength(200) title: string;
  @IsString() @MinLength(1) @MaxLength(40_000) contentMd: string;
  @IsString() categoryId: string;
  @IsOptional() @IsArray() @ArrayMaxSize(5) @IsString({ each: true }) tags?: string[];
}
class EditPostDto {
  @IsOptional() @IsString() @MinLength(5) @MaxLength(200) title?: string;
  @IsOptional() @IsString() @MaxLength(40_000) contentMd?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(5) @IsString({ each: true }) tags?: string[];
}
class ModPostDto {
  @IsOptional() @IsBoolean() pinned?: boolean;
  @IsOptional() @IsBoolean() locked?: boolean;
}
class CommentDto {
  @IsString() postId: string;
  @IsString() @MinLength(1) @MaxLength(10_000) contentMd: string;
  @IsOptional() @IsString() parentId?: string;
}
class EditCommentDto { @IsString() @MinLength(1) @MaxLength(10_000) contentMd: string }
class VoteDto { @IsIn(['UP', 'DOWN']) type: 'UP' | 'DOWN' }
class CategoryDto {
  @IsString() @MaxLength(40) name: string;
  @IsOptional() @IsString() @MaxLength(200) desc?: string;
  @IsOptional() @Matches(/^#[0-9a-f]{6}$/i) color?: string;
}
class ProfileDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(60) name?: string;
  @IsOptional() @IsString() @MaxLength(300) bio?: string;
  @IsOptional() @IsString() @MaxLength(500) avatarUrl?: string;
}

@Controller()
export class ForumController {
  constructor(private forum: ForumService, private prisma: PrismaService) {}

  // categories & tags
  @Get('categories')
  async categories() {
    const cats = await this.prisma.category.findMany({ orderBy: [{ order: 'asc' }, { name: 'asc' }], include: { _count: { select: { posts: { where: { status: 'PUBLISHED' } } } } } });
    return cats.map(({ _count, ...c }) => ({ ...c, posts: _count.posts }));
  }

  @Post('categories')
  @UseGuards(JwtGuard)
  @MinRole('ADMIN')
  createCategory(@Body() dto: CategoryDto) {
    return this.prisma.category.create({ data: { ...dto, slug: slugify(dto.name) } });
  }

  @Get('tags')
  async tags() {
    const tags = await this.prisma.tag.findMany({ include: { _count: { select: { posts: { where: { status: 'PUBLISHED' } } } } } });
    return tags.map(({ _count, ...t }) => ({ ...t, posts: _count.posts })).filter((t) => t.posts > 0).sort((a, b) => b.posts - a.posts).slice(0, 30);
  }

  // posts
  @Get('posts')
  @UseGuards(OptionalJwtGuard)
  list(@Query() q: ListQuery, @CurrentUser() me?: JwtUser) {
    return this.forum.list(q, me);
  }

  @Get('posts/:id')
  @UseGuards(OptionalJwtGuard)
  get(@Param('id') id: string, @CurrentUser() me?: JwtUser) {
    return this.forum.get(id, me);
  }

  @Post('posts')
  @UseGuards(JwtGuard)
  create(@CurrentUser() me: JwtUser, @Body() dto: PostDto) {
    return this.forum.createPost(me, dto);
  }

  @Patch('posts/:id')
  @UseGuards(JwtGuard)
  update(@Param('id') id: string, @CurrentUser() me: JwtUser, @Body() dto: EditPostDto) {
    return this.forum.updatePost(id, me, dto);
  }

  @Delete('posts/:id')
  @UseGuards(JwtGuard)
  remove(@Param('id') id: string, @CurrentUser() me: JwtUser) {
    return this.forum.deletePost(id, me);
  }

  @Patch('posts/:id/mod')
  @UseGuards(JwtGuard)
  @MinRole('MOD')
  mod(@Param('id') id: string, @CurrentUser() me: JwtUser, @Body() dto: ModPostDto) {
    return this.forum.modPost(id, me, dto);
  }

  @Post('posts/:id/vote')
  @UseGuards(JwtGuard)
  vote(@Param('id') id: string, @CurrentUser() me: JwtUser, @Body() dto: VoteDto) {
    return this.forum.vote(me, { postId: id }, dto.type);
  }

  @Post('posts/:id/bookmark')
  @UseGuards(JwtGuard)
  bookmark(@Param('id') id: string, @CurrentUser() me: JwtUser) {
    return this.forum.toggleBookmark(me, id);
  }

  @Get('bookmarks')
  @UseGuards(JwtGuard)
  bookmarks(@CurrentUser() me: JwtUser) {
    return this.forum.bookmarks(me);
  }

  // comments
  @Post('comments')
  @UseGuards(JwtGuard)
  comment(@CurrentUser() me: JwtUser, @Body() dto: CommentDto) {
    return this.forum.comment(me, dto);
  }

  @Patch('comments/:id')
  @UseGuards(JwtGuard)
  editComment(@Param('id') id: string, @CurrentUser() me: JwtUser, @Body() dto: EditCommentDto) {
    return this.forum.editComment(id, me, dto.contentMd);
  }

  @Delete('comments/:id')
  @UseGuards(JwtGuard)
  deleteComment(@Param('id') id: string, @CurrentUser() me: JwtUser) {
    return this.forum.deleteComment(id, me);
  }

  @Post('comments/:id/vote')
  @UseGuards(JwtGuard)
  voteComment(@Param('id') id: string, @CurrentUser() me: JwtUser, @Body() dto: VoteDto) {
    return this.forum.vote(me, { commentId: id }, dto.type);
  }

  // users
  @Get('users')
  async users(@Query('q') q = '') {
    const contains = { contains: q.replace(/^@/, ''), mode: 'insensitive' as const };
    return this.prisma.user.findMany({
      where: q ? { OR: [{ handle: contains }, { name: contains }] } : {},
      select: { id: true, name: true, handle: true, avatarUrl: true, role: true, karma: true },
      orderBy: { karma: 'desc' },
      take: 10,
    });
  }

  @Get('users/:handle')
  async profile(@Param('handle') handle: string) {
    const u = await this.prisma.user.findFirst({
      where: { OR: [{ handle: handle.toLowerCase() }, { id: handle }] },
      select: { id: true, name: true, handle: true, bio: true, avatarUrl: true, role: true, karma: true, createdAt: true, bannedUntil: true, _count: { select: { posts: { where: { status: 'PUBLISHED' } }, comments: true } } },
    });
    if (!u) throw new NotFoundException('User not found');
    return u;
  }

  @Patch('users/me')
  @UseGuards(JwtGuard)
  async updateMe(@CurrentUser() me: JwtUser, @Body() dto: ProfileDto) {
    return publicUser(await this.prisma.user.update({ where: { id: me.sub }, data: dto }));
  }
}

@Module({ controllers: [ForumController], providers: [ForumService], exports: [ForumService] })
export class ForumModule {}
