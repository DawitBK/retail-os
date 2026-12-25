import { createHash } from 'node:crypto';
import { COMMON_PASSWORDS } from './common-passwords.js';

const key = (password: string) =>
  createHash('sha256').update(password.toLowerCase()).digest().subarray(0, 6).toString('base64');

const common = new Set(COMMON_PASSWORDS.replaceAll('\n', '').match(/.{8}/g));

/** Words anyone would try first here, besides the person's own name and address. */
const OUR_WORDS = ['retail', 'retailos', 'owner', 'manager', 'accountant', 'cashier', 'password'];

/** What has to be left when the words that are easy to guess are taken out. */
const LEAST_LEFT = 8;

/**
 * Why a password would be guessed early, in words for the person choosing it; null when it is fine.
 * Length is checked by the contract. There are no rules about which characters to use.
 */
export function weakness(password: string, about: string[] = []): string | null {
  if (common.has(key(password))) return 'This password is on lists of leaked passwords';
  if (new Set(password.toLowerCase()).size < 5)
    return 'This password repeats the same few characters';
  const words = [...OUR_WORDS, ...about.flatMap((a) => a.toLowerCase().split(/[^\p{L}\p{N}]+/u))]
    .filter((w) => w.length >= 4)
    .sort((a, b) => b.length - a.length);
  let rest = password.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  for (const word of words) rest = rest.replaceAll(word, '');
  return rest.length < LEAST_LEFT
    ? 'This password is mostly a name, a role or another word that is easy to guess here'
    : null;
}
