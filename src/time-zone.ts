/**
 * The time zone jukecord keeps its time in: the daily backup's time of day and "today" in the statistics follow it.
 * A TZ the clock does not take (a misspelt zone, "Asia/Seol"; a short name such as KST or JST) leaves Node's clock on
 * UTC without a word, and the backup said "daily at 04:30" while it ran at 04:30 UTC. Said at the start and by doctor.
 */
import { nearest } from './util/near.ts';

/** This process's clock's offset from UTC (in minutes) at the start of January and of July (one is summer's). */
export function ownOffsets(now: Date = new Date()): readonly [number, number] {
  return [new Date(now.getFullYear(), 0, 1).getTimezoneOffset(), new Date(now.getFullYear(), 6, 1).getTimezoneOffset()];
}

// Whether a zone Intl knows is UTC all year (Etc/UTC, Africa/Abidjan): its clock reads as UTC's does in January and in
// July. The two are read alike and compared, never the offset's name: no offset is "GMT" to one ICU and "GMT+00:00" to
// the next (a newer Node of the same major version), which had TZ=UTC itself refused.
function utcAllYear(zone: string, now: Date = new Date()): boolean {
  const reads = (timeZone: string, date: Date) =>
    date.toLocaleString('en-US', { timeZone, dateStyle: 'short', timeStyle: 'short' });
  return [0, 6].every((month) => {
    const date = new Date(Date.UTC(now.getFullYear(), month, 1));
    return reads(zone, date) === reads('UTC', date);
  });
}

/**
 * Why the clock keeps UTC though TZ names another zone, with the zone to write instead when one can be told (the
 * zone a known alias or another case of a name stands for, or the nearest name to a misspelt one); null for a TZ it
 * takes, none, or one the C library reads itself (a rule with numbers, "UTC+9", or a file, ":/etc/localtime").
 * `offsets` is this process's clock's (tests give their own).
 */
export function timeZoneProblem(
  tz: string | undefined,
  offsets: readonly [number, number] = ownOffsets(),
): string | null {
  const zone = tz?.trim();
  // None, a rule the C library takes as it is, or a file: the clock follows it, whatever Intl says of the name.
  if (!zone || /[0-9]/.test(zone) || /^[:/]/.test(zone)) return null;
  // The clock is somewhere other than UTC: the zone was taken.
  if (offsets[0] !== 0 || offsets[1] !== 0) return null;
  // The zone a name Intl knows stands for ("JST" Asia/Tokyo, "asia/seoul" Asia/Seoul): one that is UTC all year is
  // kept as asked; another one is what to write.
  let known: string | null = null;
  try {
    known = new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone ?? null;
  } catch {
    // Not a zone Intl knows at all: a misspelt one, its nearest named below.
  }
  if (known !== null && utcAllYear(known)) return null;
  // A name of the zone people mean (Area/City) only: short names are too near each other to guess from (KST, EST).
  const near = known ?? (zone.includes('/') ? nearest(zone, Intl.supportedValuesOf('timeZone')) : null);
  return `TZ ${zone} is not a time zone this machine's clock takes, so jukecord keeps its time in UTC (the daily backup, "today" in the statistics); write ${near ?? 'one it takes, by its Area/City name (Asia/Seoul, say)'}`;
}

/**
 * The zone this process's clock keeps its time in, by name, for what doctor says of a time of day: UTC when the TZ
 * given is not taken (see timeZoneProblem), the TZ as written when it is, else the system's own zone. `offsets` as
 * timeZoneProblem takes them.
 */
export function clockZone(
  env: NodeJS.ProcessEnv = process.env,
  offsets: readonly [number, number] = ownOffsets(),
): string {
  const zone = env.TZ?.trim();
  if (zone && timeZoneProblem(zone, offsets) !== null) return 'UTC';
  if (zone) return zone;
  return Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
}
