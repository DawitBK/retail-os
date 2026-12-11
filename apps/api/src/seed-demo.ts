import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { parseEnv } from '@retail/kit';
import { z } from 'zod';
import { AppModule } from './app.module.js';
import { configureTimezone } from './common/time.js';
import { envSchema } from './config.js';
import { DemoNotSeededError, seedDemo } from './seed/demo.js';

/**
 * Fill a database with a connected demo business: six months of trading, replayed through the real
 * services so the stock, the books and the reports agree. Safe to run again (it steps over what is
 * done), never deletes anything, and refuses a production database unless told to.
 *
 *   DATABASE_URL=... JWT_SECRET=... node dist/seed-demo.js [--days=180] [--allow-production]
 *   DATABASE_URL=... JWT_SECRET=... node dist/seed-demo.js --top-up [--allow-production]
 *
 * It needs an owner (owner:bootstrap). Staff it has to create get DEMO_STAFF_PASSWORD.
 *
 * A demo that is left alone goes stale: every "last 30 days" panel empties once the newest sale is a month old. --top-up
 * carries a finished demo forward to today, replaying only the days after the last one that traded (the history already
 * there is never touched), and does nothing when the database is already current. Run it daily to keep a hosted demo alive.
 */
const env = parseEnv(
  envSchema.extend({
    DEMO_STAFF_PASSWORD: z.string().min(12).max(128).optional(),
    DEMO_STAFF_EMAIL_DOMAIN: z.string().min(3).default('retail.example'),
  }),
);
const flag = (name: string) => process.argv.find((a) => a.startsWith(`--${name}`));
const topUp = flag('top-up') !== undefined;
const days = Number(flag('days')?.split('=')[1] ?? 180);
if (topUp && flag('days')) {
  process.stderr.write('--top-up goes on from where the demo stopped; it takes no --days\n');
  process.exit(2);
}
if (!Number.isInteger(days) || days < 30 || days > 400) {
  process.stderr.write('--days must be a whole number from 30 to 400\n');
  process.exit(2);
}
if (env.NODE_ENV === 'production' && !flag('allow-production')) {
  process.stderr.write(
    'NODE_ENV is production. The demo seed only fills a database that is meant to hold demo data;\n' +
      'if this one is, run it again with --allow-production.\n',
  );
  process.exit(2);
}

configureTimezone(env.BUSINESS_TIMEZONE);
const app = await NestFactory.createApplicationContext(
  AppModule.register(env.DATABASE_URL, {
    jwtSecret: env.JWT_SECRET,
    accessTtlSeconds: env.ACCESS_TOKEN_TTL_SECONDS,
    refreshTtlSeconds: env.REFRESH_TOKEN_TTL_SECONDS,
  }),
  { logger: ['error', 'warn'] },
);
try {
  const report = await seedDemo(app, {
    days,
    topUp,
    log: (line) => process.stdout.write(`${line}\n`),
    staffPassword: env.DEMO_STAFF_PASSWORD,
    staffEmailDomain: env.DEMO_STAFF_EMAIL_DOMAIN,
  });
  if (report.alreadySeeded) {
    process.stdout.write(
      topUp
        ? 'The demo data is already up to date; nothing was changed.\n'
        : 'The demo data is already in this database; nothing was changed.\n',
    );
  } else {
    process.stdout.write(
      `${topUp ? 'Carried the demo forward; it now spans' : 'Replayed'} ${report.days} days.\n${JSON.stringify(report.counts, null, 2)}\n`,
    );
    for (const c of report.checks)
      process.stdout.write(`${c.ok ? 'OK  ' : 'FAIL'} ${c.name} (${c.detail})\n`);
    if (report.checks.some((c) => !c.ok)) process.exitCode = 1;
  }
} catch (e) {
  // Exit code 3 means "there is no demo here to carry forward": a caller that runs this on a schedule treats it as nothing to do.
  if (!(e instanceof DemoNotSeededError)) throw e;
  process.stderr.write(`${e.message}\n`);
  process.exitCode = 3;
} finally {
  await app.close();
}
