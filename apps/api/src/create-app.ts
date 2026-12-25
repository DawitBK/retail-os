import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { applyKit } from '@retail/kit';
import type { Logger } from 'pino';
import { AppModule } from './app.module.js';
import { configureTimezone } from './common/time.js';
import type { Env } from './config.js';

export interface AppOptions {
  logger?: Logger;
}

/** Build the application. Shared by `main.ts` and the integration tests. */
export async function createApp(env: Env, options: AppOptions = {}): Promise<INestApplication> {
  configureTimezone(env.BUSINESS_TIMEZONE);
  const app = await NestFactory.create(
    AppModule.register(
      env.DATABASE_URL,
      {
        jwtSecret: env.JWT_SECRET,
        accessTtlSeconds: env.ACCESS_TOKEN_TTL_SECONDS,
        refreshTtlSeconds: env.REFRESH_TOKEN_TTL_SECONDS,
        sessionHours: { till: env.TILL_SESSION_HOURS, office: env.OFFICE_SESSION_DAYS * 24 },
        requireSecondFactor: env.REQUIRE_SECOND_FACTOR,
        oidc:
          env.OIDC_ISSUER && env.OIDC_CLIENT_ID && env.OIDC_CLIENT_SECRET
            ? {
                issuer: env.OIDC_ISSUER,
                clientId: env.OIDC_CLIENT_ID,
                clientSecret: env.OIDC_CLIENT_SECRET,
                internalUrl: env.OIDC_INTERNAL_URL,
              }
            : undefined,
      },
      {
        outbox: { pollMs: env.OUTBOX_POLL_MS },
        rules: {
          cashiersSeeCosts: env.CASHIERS_SEE_COSTS,
          ownerApprovalAboveMinor: env.OWNER_APPROVAL_ABOVE,
          cashCountReminder: env.CASH_COUNT_REMINDER,
        },
      },
    ),
    { logger: env.NODE_ENV === 'test' ? false : ['error', 'warn'] },
  );
  applyKit(app, options.logger);
  await app.init();
  return app;
}
