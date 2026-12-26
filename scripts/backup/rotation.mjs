/**
 * Which old backups may go. The newest `keep` stay, and so does the newest of each of the last
 * `keepMonthly` months, so a mistake nobody noticed for weeks can still be undone.
 *
 * Only backups that were just read and found good are counted or removed. A damaged one is never
 * counted as a copy that is kept, and never removed either: a person should look at it.
 */
export function planRotation(backups, { keep, keepMonthly }) {
  if (!Number.isInteger(keep) || keep < 1) throw new Error('keep must be at least 1');
  if (!Number.isInteger(keepMonthly) || keepMonthly < 0) throw new Error('keepMonthly must be 0+');
  const good = backups.filter((b) => b.good).sort((a, b) => b.at.localeCompare(a.at));
  const kept = new Set(good.slice(0, keep));
  const months = new Set();
  for (const b of good) {
    const month = b.at.slice(0, 7);
    if (months.has(month)) continue;
    if (months.size === keepMonthly) break;
    months.add(month);
    kept.add(b);
  }
  return {
    keep: good.filter((b) => kept.has(b)),
    remove: good.filter((b) => !kept.has(b)),
    damaged: backups.filter((b) => !b.good),
  };
}
