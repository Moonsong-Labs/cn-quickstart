// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

/** The validated values needed to request a license renewal. */
export interface RenewalInput {
  feeAmount: string;
  extensionMicros: string;
  settlementMicros: bigint;
  description: string;
}

/** A request that passed every check. */
type RenewalInputResult = { ok: true } & RenewalInput;
/** A rejected request. The message is safe to return to the client. */
type RenewalInputError = { ok: false; message: string };

/** The reviver context for a primitive. `source` holds the JSON token exactly as it was sent. */
interface JsonNumberSource {
  source?: string;
}

/** `JSON.parse` with the source-text reviver argument, which the ES2024 typings omit. */
type ParseWithNumberSource = (
  text: string,
  reviver: (this: unknown, key: string, value: unknown, context?: JsonNumberSource) => unknown,
) => unknown;

/** Matches the durations Java's `Duration.parse` accepts: days through seconds, each with its own sign. */
const durationPattern =
  /^([+-])?P(?:([+-]?\d+)D)?(?:T(?=[+-]?\d)(?:([+-]?\d+)H)?(?:([+-]?\d+)M)?(?:([+-]?\d+)(?:[.,](\d{0,9}))?S)?)?$/i;
/** The largest signed 64-bit integer, the most seconds a Java `Duration` can hold. */
const maximumInt64 = 9_223_372_036_854_775_807n;
/** The smallest signed 64-bit integer, the fewest seconds a Java `Duration` can hold. */
const minimumInt64 = -maximumInt64 - 1n;
const nanosecondsPerSecond = 1_000_000_000n;
const nanosecondsPerMicrosecond = 1_000n;
/** Epoch milliseconds at the start of year 1, the earliest supported timestamp. */
const millisecondsPerYearOne = -62_135_596_800_000;
/** Epoch milliseconds at the start of year 10000, the first unsupported timestamp. */
const millisecondsPerYearTenThousand = 253_402_300_800_000;

/** Converts a JSON numeric token to its exact Daml Decimal 10 representation. */
function parseFeeAmount(source: string): string | undefined {
  const token = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(source);
  if (!token) return undefined;

  const [, sign, integer, fraction = '', exponentText = '0'] = token;
  const exponent = Number(exponentText);
  if (sign === '-' || !Number.isSafeInteger(exponent)) return undefined;

  let digits = (integer + fraction).replace(/^0+/, '');
  if (!digits) return undefined;

  let scale = fraction.length - exponent;
  if (scale < 0) {
    const integerDigits = digits.length - scale;
    if (integerDigits > 28) return undefined;
    digits += '0'.repeat(-scale);
    scale = 0;
  }

  if (scale > 10) {
    // Scan backwards: an unanchored /0+$/ takes quadratic time on a long run of inner zeros.
    let end = digits.length;
    while (scale > 10 && digits[end - 1] === '0') {
      end -= 1;
      scale -= 1;
    }
    digits = digits.slice(0, end);
  }
  // Decimal 10 has room for at most 28 integer and 10 fractional digits.
  if (scale > 10 || digits.length - scale > 28) return undefined;

  const paddedDigits = digits.padStart(scale + 1, '0');
  if (scale === 0) return paddedDigits;
  return `${paddedDigits.slice(0, -scale)}.${paddedDigits.slice(-scale)}`;
}

/** True when the value fits in a signed 64-bit integer, both limits included. */
function fitsInt64(value: bigint) {
  return value >= minimumInt64 && value <= maximumInt64;
}

/** Parses Java-compatible ISO-8601 fixed-length durations into nanoseconds. */
function parseDurationNanoseconds(value: string): bigint | undefined {
  const match = durationPattern.exec(value);
  if (!match) return undefined;

  const [
    ,
    overallSign = '+',
    days = '0',
    hours = '0',
    minutes = '0',
    seconds = '0',
    fraction = '',
  ] = match;
  if (match.slice(2, 6).every((part) => part === undefined)) return undefined;

  let wholeSeconds = BigInt(seconds);
  if (!fitsInt64(wholeSeconds)) return undefined;
  // Duration.parse checks each multiplication and adds from seconds up to days.
  for (const component of [BigInt(minutes) * 60n, BigInt(hours) * 3_600n, BigInt(days) * 86_400n]) {
    if (!fitsInt64(component)) return undefined;
    wholeSeconds += component;
    if (!fitsInt64(wholeSeconds)) return undefined;
  }
  const fractionalNanoseconds =
    BigInt(fraction.padEnd(9, '0') || '0') * (seconds.startsWith('-') ? -1n : 1n);
  const nanoseconds = wholeSeconds * nanosecondsPerSecond + fractionalNanoseconds;
  if (!fitsInt64(floorDiv(nanoseconds, nanosecondsPerSecond))) return undefined;
  const signedNanoseconds = overallSign === '-' ? -nanoseconds : nanoseconds;
  return fitsInt64(floorDiv(signedNanoseconds, nanosecondsPerSecond))
    ? signedNanoseconds
    : undefined;
}

/** Returns whole microseconds as a string, dropping any remainder. Undefined below one microsecond. */
function formatDurationNanoseconds(nanoseconds: bigint): string | undefined {
  const micros = nanoseconds / nanosecondsPerMicrosecond;
  if (micros <= 0n) return undefined;
  return micros.toString();
}

/** Validates the JSON body and retains the original fee token to avoid binary floating point. */
export function parseRenewalRequest(text: string): RenewalInputResult | RenewalInputError {
  const feeSources = new WeakMap<object, string>();
  let body: unknown;
  try {
    const parse = JSON.parse as ParseWithNumberSource;
    body = parse(text, function (key, value, context) {
      if (
        key === 'licenseFeeCc' &&
        context?.source !== undefined &&
        typeof this === 'object' &&
        this !== null
      )
        feeSources.set(this, context.source);
      return value;
    });
  } catch {
    return { ok: false, message: 'Invalid request body' };
  }

  if (typeof body !== 'object' || body === null || Array.isArray(body))
    return { ok: false, message: 'Invalid renewal request' };

  const fields = body as Record<string, unknown>;
  const feeSource = feeSources.get(fields);
  if (
    !Object.hasOwn(fields, 'licenseFeeCc') ||
    typeof fields.licenseFeeCc !== 'number' ||
    feeSource === undefined ||
    !Object.hasOwn(fields, 'licenseExtensionDuration') ||
    typeof fields.licenseExtensionDuration !== 'string' ||
    !Object.hasOwn(fields, 'settleBeforeDuration') ||
    typeof fields.settleBeforeDuration !== 'string' ||
    !Object.hasOwn(fields, 'description') ||
    typeof fields.description !== 'string'
  ) {
    return { ok: false, message: 'Invalid renewal request' };
  }

  const feeAmount = parseFeeAmount(feeSource);
  if (!feeAmount) return { ok: false, message: 'licenseFeeCc must be a positive Decimal 10 value' };

  const extensionNanoseconds = parseDurationNanoseconds(fields.licenseExtensionDuration);
  if (extensionNanoseconds !== undefined && !fitsInt64(extensionNanoseconds))
    return { ok: false, message: 'licenseExtensionDuration is too large' };
  const extensionMicros =
    extensionNanoseconds === undefined
      ? undefined
      : formatDurationNanoseconds(extensionNanoseconds);
  if (extensionMicros === undefined)
    return {
      ok: false,
      message: 'licenseExtensionDuration must be a positive duration of at least one microsecond',
    };
  const settlementNanoseconds = parseDurationNanoseconds(fields.settleBeforeDuration);
  const settlementMicros =
    settlementNanoseconds === undefined
      ? undefined
      : settlementNanoseconds / nanosecondsPerMicrosecond;
  if (settlementMicros === undefined || settlementMicros <= 0n)
    return { ok: false, message: 'settleBeforeDuration must be positive' };

  return {
    ok: true,
    feeAmount,
    extensionMicros,
    settlementMicros,
    description: fields.description,
  };
}

/**
 * Divides rounding towards negative infinity, where bigint division rounds towards zero. Expects a
 * positive divisor.
 */
function floorDiv(value: bigint, divisor: bigint) {
  const quotient = value / divisor;
  return value % divisor < 0n ? quotient - 1n : quotient;
}

/** True for epoch milliseconds in years 1 through 9999. */
function timestampInSupportedRange(milliseconds: bigint) {
  return (
    milliseconds >= BigInt(millisecondsPerYearOne) &&
    milliseconds < BigInt(millisecondsPerYearTenThousand)
  );
}

/**
 * Formats epoch microseconds as UTC ISO-8601 with six fractional digits. Undefined outside years 1
 * through 9999.
 */
function formatTimestamp(microseconds: bigint) {
  const milliseconds = floorDiv(microseconds, 1_000n);
  if (!timestampInSupportedRange(milliseconds)) return undefined;

  const iso = new Date(Number(milliseconds)).toISOString();
  const fraction = (microseconds - milliseconds * 1_000n).toString().padStart(3, '0');
  return `${iso.slice(0, -1)}${fraction}Z`;
}

/** Builds ledger timestamps with microsecond precision within the supported calendar range. */
export function renewalTimestamps(
  settlementMicros: bigint,
  nowMilliseconds = Date.now(),
): { requestedAt: string; settleBefore: string } | undefined {
  if (!Number.isSafeInteger(nowMilliseconds)) return undefined;

  const nowMicros = BigInt(nowMilliseconds) * 1_000n;
  const requestedAt = formatTimestamp(nowMicros);
  const settleBefore = formatTimestamp(nowMicros + settlementMicros);
  if (!requestedAt || !settleBefore) return undefined;
  return { requestedAt, settleBefore };
}

/** Parses a stored license timestamp without dropping the ledger's microsecond precision. */
export function timestampMicros(value: string) {
  const timestamp =
    /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.(\d{1,6}))?(?:Z|[+-]\d{2}:\d{2})$/i.exec(
      value,
    );
  const milliseconds = Date.parse(value);
  if (!timestamp || !Number.isFinite(milliseconds)) throw new Error('Invalid license timestamp');
  const [, date, fraction = ''] = timestamp;
  // Date.parse normalizes dates such as February 30, so check the original calendar date.
  if (new Date(date).toISOString().slice(0, 10) !== date)
    throw new Error('Invalid license timestamp');
  return BigInt(milliseconds) * 1_000n + BigInt(fraction.padEnd(6, '0').slice(3));
}
