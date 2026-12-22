import { ApiError, type RuleConditions } from './api';

const ZERO_DECIMAL_CURRENCIES = new Set([
  'BIF',
  'CLP',
  'DJF',
  'GNF',
  'ISK',
  'JPY',
  'KMF',
  'KRW',
  'PYG',
  'RWF',
  'UGX',
  'VND',
  'VUV',
  'XAF',
  'XOF',
  'XPF',
]);

export function getCurrencyDivisor(currency: string): number {
  const code = (currency || 'NOK').toUpperCase();
  return ZERO_DECIMAL_CURRENCIES.has(code) ? 1 : 100;
}

export function minorToMajorString(minor: number, currency: string): string {
  const divisor = getCurrencyDivisor(currency);
  if (divisor === 1) {
    return String(minor);
  }
  return (minor / divisor).toFixed(2);
}

const GROUPED_AMOUNT_PATTERNS = [
  { pattern: /^(?:\d+|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d{0,2})?$/, group: ',' },
  { pattern: /^(?:\d+|[1-9]\d{0,2}(?:\.\d{3})+)(?:,\d{0,2})?$/, group: '.' },
];

/**
 * Parses a typed amount in English ("25,000.00") or Norwegian ("25.000,00" or "25 000,00")
 * notation. A separator followed by three digits groups thousands, so "25.000" is 25000.
 */
export function parseMajorAmount(raw: string): number {
  const compact = raw.replace(/\s/g, '');
  if (!compact) {
    throw new Error('Amount is required.');
  }
  const match = GROUPED_AMOUNT_PATTERNS.find(({ pattern }) =>
    pattern.test(compact),
  );
  if (!match) {
    throw new Error('Enter a valid non-negative amount.');
  }
  return Number(compact.replaceAll(match.group, '').replace(',', '.'));
}

export function parseMajorAmountToMinor(
  raw: string,
  currency: string,
): number {
  return Math.round(parseMajorAmount(raw) * getCurrencyDivisor(currency));
}

/**
 * Formats basis points (100 bps = 1%) cleanly as a percentage string.
 */
export function formatBpsPercent(bps: number): string {
  return `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 2)}%`;
}

/**
 * Formats an integer minor-unit amount cleanly with its currency code.
 * Handles 0-decimal currencies such as JPY, ISK, and KRW.
 */
export function formatMinorAmount(
  minor: number,
  currency: string,
  options?: { signed?: boolean },
): string {
  const code = (currency || 'NOK').toUpperCase();
  const divisor = getCurrencyDivisor(code);
  const decimals = divisor === 1 ? 0 : 2;
  const formatted = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(Math.abs(minor) / divisor);

  let sign = '';
  if (minor < 0) {
    sign = '-';
  } else if (options?.signed && minor > 0) {
    sign = '+';
  }

  return `${sign}${formatted} ${code}`;
}

export function formatDate(iso: string | null): string {
  if (!iso) return '–';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(date);
}

export function formatDateTime(iso: string | null): string {
  if (!iso) return '–';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

export function maskAccountIdentifier(
  iban: string | null,
  bban: string | null,
): string {
  const raw = (iban || bban || '').replace(/\s+/g, '');
  if (!raw) return 'No IBAN/BBAN';
  if (raw.length <= 8) return raw;
  const prefix = iban ? raw.slice(0, 4) : raw.slice(0, 2);
  const suffix = raw.slice(-4);
  return `${prefix} •••• ${suffix}`;
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    return error.detail;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return 'Request failed. Please try again.';
}

/**
 * Converts a RuleConditions object into concise human-readable chips for UI display.
 */
export function formatRuleConditionChips(
  conditions: RuleConditions,
  accountNames?: ReadonlyMap<string, string>,
): string[] {
  const chips: string[] = [];

  if (conditions.merchant_exact) {
    chips.push(`Merchant = "${conditions.merchant_exact}"`);
  }
  if (conditions.merchant_contains) {
    chips.push(`Merchant contains "${conditions.merchant_contains}"`);
  }
  if (conditions.counterparty_iban) {
    chips.push(`IBAN = ${conditions.counterparty_iban}`);
  }
  if (conditions.remittance_contains) {
    chips.push(`Remittance contains "${conditions.remittance_contains}"`);
  }
  if (conditions.remittance_regex) {
    chips.push(`Regex /${conditions.remittance_regex}/`);
  }
  if (conditions.mcc) {
    chips.push(`MCC = ${conditions.mcc}`);
  }
  if (conditions.direction) {
    chips.push(`Direction: ${conditions.direction}`);
  }
  if (
    conditions.min_amount_minor !== undefined &&
    conditions.min_amount_minor !== null
  ) {
    chips.push(`Min ${(conditions.min_amount_minor / 100).toFixed(2)}`);
  }
  if (
    conditions.max_amount_minor !== undefined &&
    conditions.max_amount_minor !== null
  ) {
    chips.push(`Max ${(conditions.max_amount_minor / 100).toFixed(2)}`);
  }
  if (conditions.account_id) {
    const label =
      accountNames?.get(conditions.account_id) ?? conditions.account_id;
    chips.push(`Account: ${label}`);
  }

  return chips;
}

/**
 * Normalized merchant names are stored in lowercase so they can be matched;
 * capitalize each word for display ("rema 1000" -> "Rema 1000").
 */
export function formatMerchantName(name: string): string {
  return name.replace(
    /(^|[\s\-.&/])(\p{L})/gu,
    (_, sep: string, letter: string) => sep + letter.toLocaleUpperCase(),
  );
}

export function getTransactionTitle(tx: {
  merchant_normalized: string | null;
  merchant_raw: string | null;
  remittance_info: string | null;
}): string {
  if (tx.merchant_normalized) return formatMerchantName(tx.merchant_normalized);
  return tx.merchant_raw || tx.remittance_info || 'Untitled transaction';
}
