/** Parses a whole number followed by a duration unit, as in `20m`. */
export function parseDuration(duration: string) {
  const match = /^(\d+)([smhd])$/.exec(duration);
  return match ? { value: Number(match[1]), unit: match[2] } : undefined;
}

/** Checks whether the duration has a positive, finite value. */
export function isPositiveDuration(duration: string): boolean {
  const parsed = parseDuration(duration);
  return parsed !== undefined && Number.isFinite(parsed.value) && parsed.value > 0;
}

const UNIT_NAME: Record<string, string> = { s: 'second', m: 'minute', h: 'hour', d: 'day' };

/** Writes a duration in words, as in `20 minutes`. Returns any other text as it is. */
export function formatDuration(duration: string): string {
  const parsed = parseDuration(duration);
  if (!parsed) return duration;
  return `${parsed.value} ${UNIT_NAME[parsed.unit]}${parsed.value === 1 ? '' : 's'}`;
}

export function toISO_8601(duration: string): string {
  const parsed = parseDuration(duration);
  if (!parsed) throw new Error(`Invalid duration format: ${duration}`);

  const { value, unit } = parsed;

  switch (unit) {
    case 's':
      return `PT${value}S`;
    case 'm':
      return `PT${value}M`;
    case 'h':
      return `PT${value}H`;
    case 'd':
      return `P${value}D`;
    default:
      throw new Error(`Unknown duration unit: ${unit}`);
  }
}
