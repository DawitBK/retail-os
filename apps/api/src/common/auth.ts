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
import { and, eq, gt, isNull } from 'drizzle-orm';
import { jwtVerify, SignJWT } from 'jose';
import { z } from 'zod';
import { DB, type Database } from '../db/db.module.js';
import { refreshTokens, users, type Role, type SignInMethod } from '../db/schema.js';
import { getRequestId, ProblemException } from '@retail/kit';
import { forbidden, unauthorized } from './errors.js';
import { now } from './time.js';

export interface Principal {
  userId: string;
  role: Role;
  /** The session of the request; a command that acts for someone has none. */
  sessionId?: string;
  sessionEndsAt?: Date;
  /** Something they have to do before anything else is open to them. */
  mustDo?: MustDo;
}

/** What an access token says: who, and in which session. What they may do is looked up, not carried. */
export interface AccessClaims {
  userId: string;
  sessionId: string;
}
const claimsSchema = z.object({ sub: z.uuid(), sid: z.uuid() });
const challengeSchema = z.object({ sub: z.uuid(), ver: z.number().int(), till: z.boolean() });
/** How long after the password the one-time code may come. */
export const CHALLENGE_SECONDS = 5 * 60;

export const PUBLIC_KEY = 'retail:public';
export const ROLES_KEY = 'retail:roles';
export const AUTH_CONFIG = 'AUTH_CONFIG';

export interface AuthConfig {
  jwtSecret: string;
  accessTtlSeconds: number;
  /** How long a session may go unused. */
  refreshTtlSeconds: number;
  /** How long a session may last at all, by where it was opened. */
  sessionHours?: { till: number; office: number };
  /** An owner or manager who signs in with a password must also have one-time codes. */
  requireSecondFactor?: boolean;
  /** Single sign-on through an OpenID Connect provider; absent means password sign-in only. */
  oidc?: {
    issuer: string;
    clientId: string;
    clientSecret: string;
    /** Where this server reaches the provider instead of the public issuer address; absent means the issuer address. */
    internalUrl?: string;
  };
}

export const SESSION_HOURS = { till: 12, office: 7 * 24 };

/** Routes are denied by default; mark a handler or controller `@Public()` to open it. */
export const Public = () => SetMetadata(PUBLIC_KEY, true);
/** What a person still has to do before anything else in the application is open to them. */
export type MustDo = 'change-password' | 'set-up-codes';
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

  /**
   * The password was right and a one-time code is still to come. It has a type of its own, so it opens nothing, and it
   * dies with any change to the account (`version`): a new password, a role taken away, codes turned off.
   */
  async signChallenge(userId: string, version: number, till: boolean): Promise<string> {
    return new SignJWT({ ver: version, till })
      .setProtectedHeader({ alg: 'HS256', typ: 'second-factor+jwt' })
      .setSubject(userId)
      .setIssuedAt()
      .setExpirationTime(`${CHALLENGE_SECONDS}s`)
      .sign(this.key);
  }

  async verifyChallenge(
    token: string,
  ): Promise<{ userId: string; version: number; till: boolean } | null> {
    try {
      const { payload } = await jwtVerify(token, this.key, {
        algorithms: ['HS256'],
        typ: 'second-factor+jwt',
      });
      const { sub, ver, till } = challengeSchema.parse(payload);
      return { userId: sub, version: ver, till };
    } catch {
      return null;
    }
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

interface SignedIn {
  role: Role;
  temporaryPasswordUntil: Date | null;
  secondFactorSince: Date | null;
  method: SignInMethod;
}

/** The first thing this person has to do, or nothing when everything their role allows is open to them. */
export function mustDoFirst(person: SignedIn, requireSecondFactor = false): MustDo | undefined {
  if (person.temporaryPasswordUntil) return 'change-password';
  const answersForMoney = person.role === 'owner' || person.role === 'manager';
  // With single sign-on the provider decides how people prove who they are.
  const byPassword = person.method !== 'single sign-on';
  if (requireSecondFactor && answersForMoney && byPassword && !person.secondFactorSince) {
    return 'set-up-codes';
  }
  return undefined;
}

const setupRequired = (mustDo: MustDo) =>
  new ProblemException(
    403,
    'setup-required',
    'Something has to be done first',
    mustDo === 'change-password' ? 'Choose a password of your own' : 'Set up one-time codes',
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
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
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
    const principal = await this.whoIs(header.slice(7).trim());
    req.principal = principal;
    if (
      principal.mustDo &&
      !this.reflector.getAllAndOverride<boolean | undefined>(DURING_SETUP_KEY, targets)
    ) {
      throw setupRequired(principal.mustDo);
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

  private async whoIs(token: string): Promise<Principal> {
    const { userId, sessionId } = await this.tokens.verifyAccessToken(token);
    const [person] = await this.db
      .select({
        role: users.role,
        temporaryPasswordUntil: users.temporaryPasswordUntil,
        secondFactorSince: users.secondFactorSince,
        method: refreshTokens.method,
        endsAt: refreshTokens.endsAt,
      })
      .from(users)
      .innerJoin(
        refreshTokens,
        and(
          eq(refreshTokens.userId, users.id),
          eq(refreshTokens.familyId, sessionId),
          isNull(refreshTokens.revokedAt),
          gt(refreshTokens.endsAt, now()),
        ),
      )
      .where(and(eq(users.id, userId), eq(users.active, true), isNull(users.deletedAt)))
      .limit(1);
    if (!person) throw unauthorized();
    const mustDo = mustDoFirst(person, this.config.requireSecondFactor);
    return { userId, role: person.role, sessionId, sessionEndsAt: person.endsAt, mustDo };
  }
}
