/** Parses a whole number followed by a duration unit, as in `20m`. */
export function parseDuration(duration: string) {
  const match = /^(\d+)([smhd])$/.exec(duration);
  return match ? { value: Number(match[1]), unit: match[2] } : undefined;
}

/** Checks whether the duration is a positive integer that JavaScript can represent safely. */
export function isPositiveDuration(duration: string): boolean {
  const parsed = parseDuration(duration);
  return parsed !== undefined && Number.isSafeInteger(parsed.value) && parsed.value > 0;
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
