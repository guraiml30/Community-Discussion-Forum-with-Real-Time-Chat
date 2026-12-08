import { Controller, Get, Injectable, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { SkipThrottle, ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { PrismaModule } from './prisma/prisma.module';
import { PrismaService } from './prisma/prisma.service';
import { CommonModule } from './common/common.module';
import { AuthModule } from './auth/auth.module';
import { ForumModule } from './forum/forum.module';
import { ChatModule } from './chat/chat.module';
import { AdminModule } from './admin/admin.module';

@SkipThrottle()
@Controller('health')
class HealthController {
  constructor(private prisma: PrismaService) {}
  @Get()
  async health() {
    await this.prisma.$queryRaw`SELECT 1`;
    return { ok: true, service: 'api', time: new Date().toISOString() };
  }
}

/**
 * Rate-limit per signed-in user (from the JWT cookie/header), falling back to IP.
 * All browser traffic reaches the API through the web container, so IP alone would lump users together.
 */
@Injectable()
class UserThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, any>): Promise<string> {
    const h: string | undefined = req.headers?.authorization;
    const token = h?.startsWith('Bearer ') ? h.slice(7) : req.cookies?.token;
    if (token) {
      try {
        const sub = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sub;
        if (sub) return `u:${sub}`;
      } catch {
        /* malformed token → fall back to IP */
      }
    }
    return req.ip;
  }
}

@Module({
  imports: [
    JwtModule.register({ global: true, secret: process.env.JWT_SECRET ?? 'agora-dev-secret', signOptions: { expiresIn: '7d' } }),
    // per user per minute (the SPA fires several requests per page; auth endpoints have a stricter 10/min)
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: Number(process.env.RATE_LIMIT ?? 300) }]),
    PrismaModule,
    CommonModule,
    AuthModule,
    ForumModule,
    ChatModule,
    AdminModule,
  ],
  controllers: [HealthController],
  providers: [{ provide: APP_GUARD, useClass: UserThrottlerGuard }],
})
export class AppModule {}
