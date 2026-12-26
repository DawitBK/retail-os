import { pageSchema, paginationQuerySchema } from '@retail/kit';
import { z } from 'zod';
import { ROLES, SIGN_IN_METHODS } from '../db/schema.js';

export const idParamsSchema = z.object({ id: z.uuid() });

export const roleSchema = z.enum(ROLES);

const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
const name = z.string().trim().min(1).max(100);
/** Length matters more than composition rules (NIST 800-63B); the upper bound limits hashing cost. */
const password = z.string().min(12).max(128);

export const userSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  firstName: z.string(),
  lastName: z.string(),
  role: roleSchema,
  active: z.boolean(),
  awaitingSetup: z
    .boolean()
    .describe('Someone else chose the password; it only serves to choose an own one'),
  secondFactor: z.boolean().describe('A one-time code is asked for after the password'),
  version: z.number().int().min(1),
  createdAt: z.iso.datetime(),
});
export type UserDto = z.output<typeof userSchema>;

export const meSchema = userSchema.extend({
  mustDo: z
    .enum(['change-password', 'set-up-codes'])
    .nullable()
    .describe('What has to be done before any other route answers'),
  sessionEndsAt: z.iso.datetime().describe('When this session is over, also when it is in use'),
  seesCosts: z.boolean().describe('Whether cost prices and profit are filled in for this person'),
});
export type MeDto = z.output<typeof meSchema>;

/** A till ends sooner than an office computer; a cashier is always at one. */
const till = z
  .boolean()
  .default(false)
  .describe('Signing in at a till that several people can reach');

export const loginSchema = z.object({ email, password: z.string().min(1).max(128), till }).strict();
export type Login = z.output<typeof loginSchema>;

export const oidcExchangeSchema = z
  .object({
    code: z.string().min(1).max(2048),
    codeVerifier: z.string().min(43).max(128),
    nonce: z.string().min(8).max(200),
    redirectUri: z.url().max(2048),
    till,
  })
  .strict();
export type OidcExchange = z.output<typeof oidcExchangeSchema>;

/** The body of the identity provider's back-channel logout call (form encoded): one signed logout token. */
export const backchannelLogoutSchema = z
  .object({ logout_token: z.string().min(20).max(8192) })
  .strict();
export type BackchannelLogout = z.output<typeof backchannelLogoutSchema>;

export const refreshSchema = z.object({ refreshToken: z.string().min(20).max(200) }).strict();
export type RefreshRequest = z.output<typeof refreshSchema>;

export const tokenPairSchema = z.object({
  accessToken: z.string(),
  refreshToken: z.string(),
  tokenType: z.literal('Bearer'),
  expiresIn: z.number().int(),
  user: userSchema,
});
export type TokenPair = z.output<typeof tokenPairSchema>;

/** The answer to a right password when a one-time code has to follow. */
export const challengeSchema = z.object({
  secondFactor: z.literal('required'),
  challenge: z.string().describe('Send it back with the code'),
  expiresIn: z.number().int(),
});
export type Challenge = z.output<typeof challengeSchema>;
export const loginResultSchema = z.union([tokenPairSchema, challengeSchema]);

const code = z
  .string()
  .trim()
  .min(6)
  .max(60)
  .describe('Six digits from the app, or one of the recovery codes');
const currentPassword = z.string().min(1).max(128);

export const secondFactorSignInSchema = z
  .object({ challenge: z.string().min(1).max(1000), code })
  .strict();
export type SecondFactorSignIn = z.output<typeof secondFactorSignInSchema>;

export const secondFactorStatusSchema = z.object({
  on: z.boolean(),
  since: z.iso.datetime().nullable(),
  recoveryCodesLeft: z.number().int().min(0),
});
export const startSecondFactorSchema = z.object({ password: currentPassword }).strict();
export type StartSecondFactor = z.output<typeof startSecondFactorSchema>;
export const secondFactorSecretSchema = z.object({
  secret: z.string().describe('To type into an app that cannot scan'),
  uri: z.string().describe('What the QR code holds'),
});
export const confirmSecondFactorSchema = z.object({ code }).strict();
export type ConfirmSecondFactor = z.output<typeof confirmSecondFactorSchema>;
export const recoveryCodesSchema = z.object({
  recoveryCodes: z.array(z.string()).describe('Each works once. They are never shown again.'),
});
export const endSecondFactorSchema = z.object({ password: currentPassword, code }).strict();
export type EndSecondFactor = z.output<typeof endSecondFactorSchema>;

/** Only the owner creates staff accounts; there is no public sign-up. */
export const createStaffSchema = z
  .object({ email, password, firstName: name, lastName: name, role: roleSchema })
  .strict();
export type CreateStaff = z.output<typeof createStaffSchema>;

export const updateStaffSchema = z
  .object({
    version: z.number().int().min(1).describe('The version you last read; a mismatch returns 409'),
    firstName: name.optional(),
    lastName: name.optional(),
    role: roleSchema.optional(),
    active: z.boolean().optional(),
    password: password.optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).some((k) => k !== 'version'), {
    message: 'Provide at least one field to change',
  });
export type UpdateStaff = z.output<typeof updateStaffSchema>;

export const changePasswordSchema = z
  .object({ currentPassword: z.string().min(1).max(128), newPassword: password })
  .strict();
export type ChangePassword = z.output<typeof changePasswordSchema>;

export const sessionSchema = z.object({
  id: z.uuid(),
  startedAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().describe('Renewed about every quarter of an hour while in use'),
  endsAt: z.iso.datetime().describe('Then it is over, also when it is in use'),
  till: z.boolean(),
  method: z.enum(SIGN_IN_METHODS),
  address: z.string().nullable(),
  device: z.string().nullable().describe('What the browser says it is'),
  current: z.boolean().describe('The session this request was made in'),
});
export type SessionDto = z.output<typeof sessionSchema>;
export const sessionListSchema = z.object({
  name: z.string(),
  secondFactor: z.boolean(),
  sessions: z.array(sessionSchema),
});
export const sessionsEndedSchema = z.object({ ended: z.number().int().min(0) });

export const listStaffQuerySchema = paginationQuerySchema.extend({
  q: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe('Case-insensitive match on name or email'),
  role: roleSchema.optional(),
});
export type ListStaffQuery = z.output<typeof listStaffQuerySchema>;
export const staffPageSchema = pageSchema(userSchema);
