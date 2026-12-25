/** The small things the backup, restore and drill commands share. */
import { BackupError } from './postgres.mjs';

export const say = (text) => process.stdout.write(`${text}\n`);
export const warn = (text) => process.stderr.write(`WARNING: ${text}\n`);

/** Explain a disk or permission failure the way a person would. */
function explain(error) {
  if (error instanceof BackupError) return error.message;
  if (error?.code === 'ENOSPC') return 'The disk is full';
  if (error?.code === 'EDQUOT') return 'The disk quota is used up';
  if (error?.code === 'EACCES' || error?.code === 'EPERM' || error?.code === 'EROFS') {
    return `Not allowed to write to ${error.path ?? 'the folder'}`;
  }
  if (String(error?.code).startsWith('ERR_PARSE_ARGS')) return error.message;
  return error?.stack ?? String(error);
}

/** Run a command; a failure is loud (standard error) and visible to a scheduler (exit code 1). */
export async function runCommand(main) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(`FAILED: ${explain(error)}\n`);
    process.exitCode = 1;
  }
}

export function wholeNumber(text, name, least) {
  const value = Number(text);
  if (!Number.isInteger(value) || value < least) {
    throw new BackupError(`${name} must be a whole number, ${least} or more`);
  }
  return value;
}
