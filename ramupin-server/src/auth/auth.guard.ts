import { HttpStatus, Injectable, SetMetadata, createParamDecorator, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService, TokenExpiredError } from '@nestjs/jwt';
import type { Request } from 'express';

import { authError } from './auth-error.js';
import { SessionService, type AccessTokenPayload } from './session.service.js';

export interface AuthUser {
  id: string;
  sessionId: string;
  /** 위치 엔진 전용 토큰으로 들어왔는지 */
  engine?: boolean;
}

const ENGINE_TOKEN_OK = 'engine-token-ok';
/** 위치 엔진 전용 토큰(scope 'loc')도 받는 곳. 위치 올리기·엔진 설정만 붙입니다 */
export const EngineTokenOk = () => SetMetadata(ENGINE_TOKEN_OK, true);

/**
 * Authorization: Bearer <access token> 검사.
 * 토큰 서명·만료뿐 아니라 "지금 이 사용자의 활성 세션인지"도 확인합니다 (기기 1대 로그인).
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly sessions: SessionService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    const [type, token] = request.headers.authorization?.split(' ') ?? [];
    if (type !== 'Bearer' || !token) throw authError(HttpStatus.UNAUTHORIZED, 'TOKEN_MISSING');

    let payload: AccessTokenPayload;
    try {
      payload = await this.jwt.verifyAsync<AccessTokenPayload>(token);
    } catch (error) {
      throw authError(HttpStatus.UNAUTHORIZED, error instanceof TokenExpiredError ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID');
    }
    // 세션 도입 전에 발급된 토큰
    if (!payload.sid) throw authError(HttpStatus.UNAUTHORIZED, 'SESSION_REVOKED');

    // 위치 엔진 토큰은 위치 올리기 말고는 못 씁니다 (새어 나가도 친구 목록·채팅은 못 봄)
    if (payload.scope === 'loc' && !this.reflector.getAllAndOverride<boolean>(ENGINE_TOKEN_OK, [context.getHandler(), context.getClass()])) {
      throw authError(HttpStatus.UNAUTHORIZED, 'TOKEN_INVALID');
    }

    await this.sessions.assertActive(payload.sub, payload.sid);
    request.user = { id: payload.sub, sessionId: payload.sid, ...(payload.scope === 'loc' ? { engine: true } : {}) };
    return true;
  }
}

/** 컨트롤러에서 로그인한 사용자: `@CurrentUser() user: AuthUser` */
export const CurrentUser = createParamDecorator((_data: unknown, context: ExecutionContext): AuthUser => {
  const request = context.switchToHttp().getRequest<Request & { user: AuthUser }>();
  return request.user;
});
