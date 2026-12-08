// Supertest checks that need no database: auth guard, role guard, internal key, DTO validation.
import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import cookieParser from 'cookie-parser';

process.env.DATABASE_URL ??= 'postgresql://x:y@127.0.0.1:1/none';
process.env.REDIS_HOST ??= '127.0.0.1';

describe('API guards & validation (no DB)', () => {
  let app: INestApplication;
  let sign: (role: string) => string;
  before(async () => {
    const { JwtModule, JwtService } = await import('@nestjs/jwt');
    const { ThrottlerModule } = await import('@nestjs/throttler');
    const { PrismaModule } = await import('../src/prisma/prisma.module');
    const { PrismaService } = await import('../src/prisma/prisma.service');
    const { AuthModule } = await import('../src/auth/auth.module');
    const { AdminModule } = await import('../src/admin/admin.module');
    const { ChatModule } = await import('../src/chat/chat.module');
    const { CommonModule, JobsService, SearchService } = await import('../src/common/common.module');
    const mod = await Test.createTestingModule({
      imports: [JwtModule.register({ global: true, secret: 'test' }), ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100 }]), PrismaModule, CommonModule, AuthModule, AdminModule, ChatModule],
    })
      .overrideProvider(PrismaService).useValue({ $connect: async () => undefined, onModuleInit: async () => undefined })
      .overrideProvider(JobsService).useValue({ onModuleInit: async () => undefined, onModuleDestroy: async () => undefined })
      .overrideProvider(SearchService).useValue({ onModuleInit: () => undefined })
      .compile();
    app = mod.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
    const jwt = new JwtService({ secret: 'test' });
    sign = (role) => jwt.sign({ sub: 'u1', role, handle: 'tester' });
  });
  after(async () => app?.close());

  it('requires a session for notifications', async () => {
    assert.equal((await request(app.getHttpServer()).get('/notify')).status, 401);
  });

  it('keeps members out of the moderation queue', async () => {
    const r = await request(app.getHttpServer()).get('/moderation/queue').set('Authorization', `Bearer ${sign('MEMBER')}`);
    assert.equal(r.status, 403);
  });

  it('keeps moderators out of admin-only webhooks', async () => {
    const r = await request(app.getHttpServer()).get('/webhooks').set('Authorization', `Bearer ${sign('MOD')}`);
    assert.equal(r.status, 403);
  });

  it('rejects internal calls without the shared key', async () => {
    assert.equal((await request(app.getHttpServer()).post('/internal/rooms/r1/messages').send({ userId: 'u1', text: 'hi' })).status, 403);
  });

  it('validates registration (handle format)', async () => {
    const r = await request(app.getHttpServer()).post('/auth/register').send({ email: 'a@b.co', password: 'longenough', name: 'A', handle: 'no spaces!' });
    assert.equal(r.status, 400);
  });
});
