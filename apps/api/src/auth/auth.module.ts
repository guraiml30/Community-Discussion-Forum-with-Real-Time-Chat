import { Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, Injectable, Module, Post, Res, UnauthorizedException, UseGuards } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Throttle } from '@nestjs/throttler';
import { IsEmail, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import * as bcrypt from 'bcryptjs';
import type { Response } from 'express';
import { User } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CurrentUser, JwtGuard, JwtUser } from './guards';

class RegisterDto {
  @IsEmail() email: string;
  @IsString() @MinLength(8) @MaxLength(128) password: string;
  @IsString() @MinLength(2) @MaxLength(60) name: string;
  @IsOptional() @Matches(/^[a-z0-9_]{3,30}$/i, { message: 'handle: 3–30 letters, digits or _' }) handle?: string;
}
class LoginDto {
  @IsEmail() email: string;
  @IsString() password: string;
}

const COOKIE = { httpOnly: true, sameSite: 'lax' as const, secure: process.env.COOKIE_SECURE === 'true', maxAge: 7 * 24 * 3600 * 1000, path: '/' };
export const publicUser = (u: User) => ({ id: u.id, email: u.email, name: u.name, handle: u.handle, role: u.role, avatarUrl: u.avatarUrl, karma: u.karma, bannedUntil: u.bannedUntil });

@Injectable()
export class AuthService {
  constructor(private prisma: PrismaService, private jwt: JwtService) {}

  private async freeHandle(base: string) {
    const clean = base.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 24) || 'user';
    for (let i = 0; i < 50; i++) {
      const h = i ? `${clean}${i}` : clean;
      if (!(await this.prisma.user.findUnique({ where: { handle: h } }))) return h;
    }
    return `${clean}${Date.now() % 100000}`;
  }

  async register(dto: RegisterDto) {
    const email = dto.email.toLowerCase();
    if (await this.prisma.user.findUnique({ where: { email } })) throw new ConflictException('Email already registered');
    if (dto.handle && (await this.prisma.user.findUnique({ where: { handle: dto.handle.toLowerCase() } }))) throw new ConflictException('That handle is taken');
    const handle = dto.handle?.toLowerCase() ?? (await this.freeHandle(dto.name));
    const user = await this.prisma.user.create({ data: { email, name: dto.name, handle, password: await bcrypt.hash(dto.password, 10) } });
    // everyone joins the public channels
    const channels = await this.prisma.room.findMany({ where: { kind: 'CHANNEL' }, select: { id: true } });
    await this.prisma.roomMember.createMany({ data: channels.map((c) => ({ roomId: c.id, userId: user.id })), skipDuplicates: true });
    return this.issue(user);
  }

  async login(dto: LoginDto) {
    const user = await this.prisma.user.findUnique({ where: { email: dto.email.toLowerCase() } });
    if (!user || !(await bcrypt.compare(dto.password, user.password))) throw new UnauthorizedException('Invalid email or password');
    if (user.bannedUntil && user.bannedUntil > new Date()) throw new ForbiddenException(`Account suspended until ${user.bannedUntil.toISOString().slice(0, 10)}`);
    return this.issue(user);
  }

  async issue(user: User) {
    const token = await this.jwt.signAsync({ sub: user.id, role: user.role, handle: user.handle });
    return { token, user: publicUser(user) };
  }
}

@Controller('auth')
export class AuthController {
  constructor(private auth: AuthService, private prisma: PrismaService, private jwt: JwtService) {}

  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @Post('register')
  async register(@Body() dto: RegisterDto, @Res({ passthrough: true }) res: Response) {
    const out = await this.auth.register(dto);
    res.cookie('token', out.token, COOKIE);
    return out;
  }

  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @Post('login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto, @Res({ passthrough: true }) res: Response) {
    const out = await this.auth.login(dto);
    res.cookie('token', out.token, COOKIE);
    return out;
  }

  @Post('logout')
  @HttpCode(200)
  logout(@Res({ passthrough: true }) res: Response) {
    res.clearCookie('token', { path: '/' });
    return { ok: true };
  }

  @Get('me')
  @UseGuards(JwtGuard)
  async me(@CurrentUser() u: JwtUser) {
    const user = await this.prisma.user.findUnique({ where: { id: u.sub } });
    if (!user) throw new UnauthorizedException();
    return publicUser(user);
  }

  /** Short-lived token for the Socket.IO handshake (the session cookie is httpOnly, so JS can't read it). */
  @Get('socket-token')
  @UseGuards(JwtGuard)
  async socketToken(@CurrentUser() u: JwtUser) {
    return { token: await this.jwt.signAsync({ sub: u.sub, role: u.role, handle: u.handle, ws: true }, { expiresIn: '12h' }) };
  }
}

@Module({ controllers: [AuthController], providers: [AuthService], exports: [AuthService] })
export class AuthModule {}
