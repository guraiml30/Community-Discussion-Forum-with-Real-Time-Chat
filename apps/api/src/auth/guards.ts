import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException, createParamDecorator } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';

export type Role = 'ADMIN' | 'MOD' | 'MEMBER';
export interface JwtUser { sub: string; role: Role; handle: string }
type Req = Request & { user?: JwtUser };

const RANK: Record<Role, number> = { MEMBER: 0, MOD: 1, ADMIN: 2 };
const ROLE_KEY = 'minRole';
/** `@MinRole('MOD')` → moderators and admins. Use with JwtGuard. */
export const MinRole = (r: Role) => SetMetadata(ROLE_KEY, r);

const tokenOf = (req: Request) => {
  const h = req.headers.authorization;
  return h?.startsWith('Bearer ') ? h.slice(7) : (req.cookies?.token as string | undefined);
};

@Injectable()
export class JwtGuard implements CanActivate {
  constructor(private jwt: JwtService, private reflector: Reflector) {}
  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest<Req>();
    const t = tokenOf(req);
    if (!t) throw new UnauthorizedException('Not signed in');
    try {
      req.user = await this.jwt.verifyAsync<JwtUser>(t);
    } catch {
      throw new UnauthorizedException('Session expired');
    }
    const min = this.reflector.getAllAndOverride<Role | undefined>(ROLE_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (min && RANK[req.user.role] < RANK[min]) throw new ForbiddenException(`${min.toLowerCase()} role required`);
    return true;
  }
}

/** Attaches req.user when a valid token exists; never rejects (public pages that personalise). */
@Injectable()
export class OptionalJwtGuard implements CanActivate {
  constructor(private jwt: JwtService) {}
  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest<Req>();
    const t = tokenOf(req);
    if (t) req.user = await this.jwt.verifyAsync<JwtUser>(t).catch(() => undefined);
    return true;
  }
}

/** Service-to-service calls from the websocket gateway. */
@Injectable()
export class InternalGuard implements CanActivate {
  canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest<Request>();
    if (req.headers['x-internal-key'] !== (process.env.INTERNAL_KEY ?? 'agora-internal-dev-key')) throw new ForbiddenException();
    return true;
  }
}

export const isMod = (u?: JwtUser) => !!u && RANK[u.role] >= RANK.MOD;
export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<Req>().user);
