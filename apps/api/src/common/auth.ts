import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  Inject,
  Injectable,
  Logger,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { and, eq, exists, isNull } from 'drizzle-orm';
import { jwtVerify, SignJWT } from 'jose';
import { z } from 'zod';
import { DB, type Database } from '../db/db.module.js';
import { refreshTokens, users, type Role } from '../db/schema.js';
import { getRequestId, ProblemException } from '@retail/kit';
import { forbidden, unauthorized } from './errors.js';

export interface Principal {
  userId: string;
  role: Role;
  /** The session of the request; a command that acts for someone has none. */
  sessionId?: string;
}

/** What an access token says: who, and in which session. What they may do is looked up, not carried. */
export interface AccessClaims {
  userId: string;
  sessionId: string;
}
const claimsSchema = z.object({ sub: z.uuid(), sid: z.uuid() });

export const PUBLIC_KEY = 'retail:public';
export const ROLES_KEY = 'retail:roles';
export const AUTH_CONFIG = 'AUTH_CONFIG';

export interface AuthConfig {
  jwtSecret: string;
  accessTtlSeconds: number;
  refreshTtlSeconds: number;
  /** Single sign-on through an OpenID Connect provider; absent means password sign-in only. */
  oidc?: {
    issuer: string;
    clientId: string;
    clientSecret: string;
    /** Where this server reaches the provider instead of the public issuer address; absent means the issuer address. */
    internalUrl?: string;
  };
}

/** Routes are denied by default; mark a handler or controller `@Public()` to open it. */
export const Public = () => SetMetadata(PUBLIC_KEY, true);
/** What a person still has to do before anything else in the application is open to them. */
export type MustDo = 'change-password';
export const DURING_SETUP_KEY = 'retail:during-setup';
/** Open also to someone who still has something to do first; every other route is closed to them until it is done. */
export const DuringSetup = () => SetMetadata(DURING_SETUP_KEY, true);
/** Restrict a handler to the listed roles (a signed-in user of any other role gets 403). */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);

export const STAFF: Role[] = ['owner', 'manager', 'accountant', 'cashier'];

/** The authenticated principal of the request (set by the global AuthGuard). */
export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): Principal => {
    const principal = context.switchToHttp().getRequest<{ principal?: Principal }>().principal;
    if (!principal) throw unauthorized();
    return principal;
  },
);

@Injectable()
export class TokenService {
  private readonly key: Uint8Array;

  constructor(@Inject(AUTH_CONFIG) private readonly config: AuthConfig) {
    this.key = new TextEncoder().encode(config.jwtSecret);
  }

  async signAccessToken({ userId, sessionId }: AccessClaims): Promise<string> {
    return new SignJWT({ sid: sessionId })
      .setProtectedHeader({ alg: 'HS256', typ: 'at+jwt' })
      .setSubject(userId)
      .setIssuedAt()
      .setExpirationTime(`${this.config.accessTtlSeconds}s`)
      .sign(this.key);
  }

  async verifyAccessToken(token: string): Promise<AccessClaims> {
    try {
      const { payload } = await jwtVerify(token, this.key, {
        algorithms: ['HS256'],
        typ: 'at+jwt',
      });
      const { sub, sid } = claimsSchema.parse(payload);
      return { userId: sub, sessionId: sid };
    } catch {
      throw unauthorized();
    }
  }
}

/** The first thing this person has to do, or null when everything their role allows is open to them. */
export const mustDoFirst = (person: { temporaryPasswordUntil: Date | null }): MustDo | null =>
  person.temporaryPasswordUntil ? 'change-password' : null;

const setupRequired = (mustDo: MustDo) =>
  new ProblemException(
    403,
    'setup-required',
    'Something has to be done first',
    'Choose a password of your own',
    { mustDo },
  );

/**
 * Every request asks the database who this is now. A token lives for minutes, and someone who was
 * dismissed, demoted or signed out must not go on working until it runs out.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly logger = new Logger('Access');

  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(DB) private readonly db: Database,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    const isPublic = this.reflector.getAllAndOverride<boolean | undefined>(PUBLIC_KEY, targets);
    if (isPublic) return true;
    const req = context.switchToHttp().getRequest<{
      method: string;
      path: string;
      headers: Record<string, string | undefined>;
      principal?: Principal;
    }>();
    const header = req.headers['authorization'];
    if (!header?.startsWith('Bearer ')) throw unauthorized();
    const { principal, mustDo } = await this.whoIs(header.slice(7).trim());
    req.principal = principal;
    if (
      mustDo &&
      !this.reflector.getAllAndOverride<boolean | undefined>(DURING_SETUP_KEY, targets)
    ) {
      throw setupRequired(mustDo);
    }

    const roles = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES_KEY, targets);
    if (roles && !roles.includes(principal.role)) {
      this.logger.warn(
        `Refused ${req.method} ${req.path} to ${principal.role} ${principal.userId} (request ${getRequestId()})`,
      );
      throw forbidden();
    }
    return true;
  }

  private async whoIs(token: string): Promise<{ principal: Principal; mustDo: MustDo | null }> {
    const { userId, sessionId } = await this.tokens.verifyAccessToken(token);
    const session = this.db
      .select({ id: refreshTokens.id })
      .from(refreshTokens)
      .where(
        and(
          eq(refreshTokens.familyId, sessionId),
          eq(refreshTokens.userId, users.id),
          isNull(refreshTokens.revokedAt),
        ),
      );
    const [person] = await this.db
      .select({ role: users.role, temporaryPasswordUntil: users.temporaryPasswordUntil })
      .from(users)
      .where(
        and(eq(users.id, userId), eq(users.active, true), isNull(users.deletedAt), exists(session)),
      );
    if (!person) throw unauthorized();
    return { principal: { userId, role: person.role, sessionId }, mustDo: mustDoFirst(person) };
  }
}
