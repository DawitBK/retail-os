import { baseEnvSchema } from '@retail/kit';
import { z } from 'zod';

export const envSchema = baseEnvSchema.extend({
  DATABASE_URL: z
    .string()
    .min(1)
    .regex(/^postgres(ql)?:\/\//, 'must be a postgres:// URL'),
  /** HMAC key for access tokens; at least 32 characters so a weak key fails at boot. */
  JWT_SECRET: z
    .string()
    .min(32, 'must be at least 32 characters')
    // Everyone can read the example's value, and whoever knows the key can sign in as the owner.
    .refine((key) => !/change-?me/i.test(key), 'is the example value; make your own'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  REFRESH_TOKEN_TTL_SECONDS: z.coerce
    .number()
    .int()
    .min(3600)
    .default(60 * 60 * 24 * 14),
  /** However much it is used, a session ends after this long: at a till (always for a cashier), and elsewhere. */
  TILL_SESSION_HOURS: z.coerce.number().int().min(1).max(168).default(12),
  OFFICE_SESSION_DAYS: z.coerce.number().int().min(1).max(90).default(7),
  /**
   * Owners and managers who sign in with a password must also use one-time codes: they set them up before
   * anything else opens. Off, each person may still turn them on. Single sign-on is left to its provider.
   */
  REQUIRE_SECOND_FACTOR: z.stringbool().default(false),
  /** Single sign-on: set all three, or none. */
  OIDC_ISSUER: z.url().optional(),
  OIDC_CLIENT_ID: z.string().min(1).optional(),
  OIDC_CLIENT_SECRET: z.string().min(1).optional(),
  /**
   * Single sign-on, optional: where THIS server reaches the provider (for example http://sso:7300), so server-to-server
   * calls stay off the public internet. An absolute http or https URL without a trailing slash. Browsers keep using OIDC_ISSUER.
   */
  OIDC_INTERNAL_URL: z
    .url({ protocol: /^https?$/, error: 'must be an absolute http or https URL' })
    .refine((value) => !value.endsWith('/'), 'must not end with a slash')
    .optional(),
  /**
   * A manager's refund, void or discount above this many birr waits for the owner's approval. 0 means every one,
   * `off` means none. It becomes santim here.
   */
  OWNER_APPROVAL_ABOVE: z
    .union([
      z.literal('off').transform(() => null),
      z.coerce
        .number()
        .int()
        .min(0)
        .max(1_000_000_000)
        .transform((birr) => birr * 100),
    ])
    .default(5000 * 100),
  /** Warn on the Alerts page when cash moved on an earlier day and was not counted since. */
  CASH_COUNT_REMINDER: z.stringbool().default(true),
  /** Cashiers see cost prices, stock values and the profit on a sale only when this is on. */
  CASHIERS_SEE_COSTS: z.stringbool().default(false),
  /** How often the API looks for events to turn into notifications, in milliseconds; 0 turns that off in this process. */
  OUTBOX_POLL_MS: z.coerce
    .number()
    .int()
    .max(3_600_000)
    .refine((ms) => ms === 0 || ms >= 100, 'must be 0 (off) or at least 100')
    .default(5000),
  /** The shop's time zone: it decides which day a sale or an expense belongs to. */
  BUSINESS_TIMEZONE: z.string().min(1).default('Africa/Addis_Ababa'),
});

export type Env = z.output<typeof envSchema>;
