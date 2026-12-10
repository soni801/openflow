import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeftRight,
  Bot,
  ChevronDown,
  Cpu,
  Eye,
  Globe,
  History,
  KeyRound,
  Landmark,
  Layers,
  Link2,
  Loader2,
  PieChart,
  RefreshCw,
  Repeat,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Tag,
  User,
  Users,
  Webhook,
} from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { type AuditLogItem, api } from '../lib/api';
import {
  formatBpsPercent,
  formatMinorAmount,
  getErrorMessage,
} from '../lib/format';
import { Collapsible } from './Collapsible';
import { SelectDropdown, type SelectOption } from './SelectDropdown';

export interface AuditLogsPanelProps {
  currentUserId?: string;
}

export type AuditSourceLabel =
  | 'You'
  | 'Shared user'
  | 'API app'
  | 'AI assistant'
  | 'Automatic';

export interface AuditDetailItem {
  label: string;
  value: string;
}

export interface AuditEntryDescription {
  title: string;
  sourceBadge: {
    label: AuditSourceLabel;
    badgeClass: string;
  };
  icon: ReactNode;
  iconContainerClass: string;
  details: AuditDetailItem[];
}

type SourceKind = 'self' | 'shared' | 'api_token' | 'mcp' | 'system';

const PAGE_LIMIT = 50;

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SOURCE_OPTIONS: SelectOption[] = [
  {
    value: '',
    label: 'All sources',
    icon: <Users className="h-3.5 w-3.5 text-slate-400" />,
  },
  {
    value: 'self',
    label: 'You',
    icon: <User className="h-3.5 w-3.5 text-emerald-400" />,
  },
  {
    value: 'shared',
    label: 'Shared users',
    icon: <Users className="h-3.5 w-3.5 text-amber-400" />,
  },
  {
    value: 'api_token',
    label: 'API apps',
    icon: <KeyRound className="h-3.5 w-3.5 text-sky-400" />,
  },
  {
    value: 'mcp',
    label: 'AI assistants (MCP)',
    icon: <Bot className="h-3.5 w-3.5 text-violet-400" />,
  },
  {
    value: 'system',
    label: 'Automatic',
    icon: <Cpu className="h-3.5 w-3.5 text-slate-400" />,
  },
];

const ACTIVITY_OPTIONS: SelectOption[] = [
  {
    value: '',
    label: 'All activity',
    icon: <Layers className="h-3.5 w-3.5 text-slate-400" />,
  },
  {
    value: 'access',
    label: 'Views & access',
    icon: <Eye className="h-3.5 w-3.5 text-sky-400" />,
  },
  {
    value: 'workspace_share',
    label: 'Sharing',
    icon: <Users className="h-3.5 w-3.5 text-amber-400" />,
  },
  {
    value: 'transaction',
    label: 'Transactions',
    icon: <ArrowLeftRight className="h-3.5 w-3.5 text-emerald-400" />,
  },
  {
    value: 'categorization_rule,category',
    label: 'Categories & rules',
    icon: <SlidersHorizontal className="h-3.5 w-3.5 text-amber-400" />,
  },
  {
    value: 'budget_plan,budget_buckets,budget_period',
    label: 'Budget',
    icon: <PieChart className="h-3.5 w-3.5 text-emerald-400" />,
  },
  {
    value: 'recurring_item',
    label: 'Recurring bills',
    icon: <Repeat className="h-3.5 w-3.5 text-violet-400" />,
  },
  {
    value: 'bank_connection,account',
    label: 'Accounts & banks',
    icon: <Landmark className="h-3.5 w-3.5 text-sky-400" />,
  },
  {
    value: 'user,session,api_token,webhook,invitation',
    label: 'Security & settings',
    icon: <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />,
  },
];

const API_PATH_LABELS: Array<{
  prefix: string;
  noun: string;
  resourceLabel: string;
}> = [
  {
    prefix: '/api/v1/transactions',
    noun: 'transactions',
    resourceLabel: 'Transactions',
  },
  {
    prefix: '/api/v1/accounts',
    noun: 'accounts',
    resourceLabel: 'Accounts',
  },
  {
    prefix: '/api/v1/budget',
    noun: 'budget',
    resourceLabel: 'Budget',
  },
  {
    prefix: '/api/v1/categories',
    noun: 'categories',
    resourceLabel: 'Categories',
  },
  {
    prefix: '/api/v1/rules',
    noun: 'categorization rules',
    resourceLabel: 'Categorization rules',
  },
  {
    prefix: '/api/v1/recurring',
    noun: 'recurring bills',
    resourceLabel: 'Recurring bills',
  },
  {
    prefix: '/api/v1/analytics',
    noun: 'spending analytics',
    resourceLabel: 'Spending & cashflow analytics',
  },
  {
    prefix: '/api/v1/bank-connections',
    noun: 'bank connections',
    resourceLabel: 'Bank connections',
  },
  {
    prefix: '/api/v1/shares',
    noun: 'sharing settings',
    resourceLabel: 'Workspace sharing',
  },
  {
    prefix: '/api/v1/webhooks',
    noun: 'webhooks',
    resourceLabel: 'Webhooks',
  },
  {
    prefix: '/api/v1/tokens',
    noun: 'API apps',
    resourceLabel: 'API apps',
  },
  {
    prefix: '/api/v1/profile',
    noun: 'profile',
    resourceLabel: 'Profile',
  },
  {
    prefix: '/api/v1/auth/me',
    noun: 'profile',
    resourceLabel: 'Profile',
  },
  {
    prefix: '/api/v1/security',
    noun: 'security settings',
    resourceLabel: 'Security settings',
  },
];

const MCP_TOOL_LABELS: Record<string, string> = {
  get_budget_overview: 'Budget overview',
  get_safe_to_spend: 'Safe-to-Spend check',
  list_accounts: 'List accounts',
  search_transactions: 'Search transactions',
  get_spending_breakdown: 'Spending breakdown',
  get_cashflow_trends: 'Cashflow trends',
  list_categories_and_rules: 'Categories & rules',
  list_recurring_items: 'Recurring bills',
  categorize_transaction: 'Categorize transaction',
  create_categorization_rule: 'Create categorization rule',
  update_budget_plan: 'Update budget plan',
  trigger_bank_sync: 'Sync bank',
};

const MCP_RESOURCE_LABELS: Record<string, string> = {
  'openflow://budget/current': 'Current Budget & Safe-to-Spend',
  'openflow://accounts': 'Connected Bank Accounts',
  'openflow://categories': 'Budget Categories & Buckets',
};

const KIND_LABELS: Record<string, string> = {
  expense: 'Expense',
  income: 'Income',
  transfer: 'Transfer',
  ignored: 'Ignored',
};

const SCOPE_LABELS: Record<string, string> = {
  'read:accounts': 'Read accounts',
  'read:transactions': 'Read transactions',
  'write:transactions': 'Edit transactions',
  'read:budget': 'Read budget',
  'write:budget': 'Edit budget',
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(
  obj: Record<string, unknown> | null,
  key: string,
): string | null {
  if (!obj) return null;
  const val = obj[key];
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readNumber(
  obj: Record<string, unknown> | null,
  key: string,
): number | null {
  if (!obj) return null;
  const val = obj[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

function readBoolean(
  obj: Record<string, unknown> | null,
  key: string,
): boolean | null {
  if (!obj) return null;
  const val = obj[key];
  return typeof val === 'boolean' ? val : null;
}

function readStringArray(
  obj: Record<string, unknown> | null,
  key: string,
): string[] {
  if (!obj) return [];
  const val = obj[key];
  if (!Array.isArray(val)) return [];
  return val
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function isUuidString(value: string): boolean {
  return UUID_REGEX.test(value.trim());
}

function humanizeSlug(raw: string, capitalizeFirst = true): string {
  const words = raw
    .split(/[._\-/]+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => part.toLowerCase());
  if (words.length === 0) return raw;
  const joined = words.join(' ');
  if (!capitalizeFirst) return joined;
  return joined.charAt(0).toUpperCase() + joined.slice(1);
}

function describeApiPath(path: string | null): {
  noun: string;
  resourceLabel: string;
} {
  if (!path) {
    return { noun: 'financial data', resourceLabel: 'Workspace data' };
  }
  const normalized = path.split('?')[0].toLowerCase();
  const match = API_PATH_LABELS.find((entry) =>
    normalized.startsWith(entry.prefix),
  );
  if (match) {
    return { noun: match.noun, resourceLabel: match.resourceLabel };
  }
  return { noun: 'financial data', resourceLabel: 'Workspace data' };
}

function formatPermissionValue(raw: string): string {
  return raw.toLowerCase() === 'write' ? 'Read & edit' : 'Read-only';
}

function formatPlainAmount(minor: number): string {
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(minor / 100);
}

function resolveSourceKind(
  item: AuditLogItem,
  currentUserId?: string,
): SourceKind {
  if (item.actor_type === 'api_token') return 'api_token';
  if (item.actor_type === 'mcp') return 'mcp';
  if (item.actor_type === 'system') return 'system';
  if (item.actor_type === 'user') {
    if (currentUserId && item.actor_id && item.actor_id !== currentUserId) {
      return 'shared';
    }
    return 'self';
  }
  return 'system';
}

function getSourceBadge(kind: SourceKind): {
  label: AuditSourceLabel;
  badgeClass: string;
} {
  switch (kind) {
    case 'self':
      return {
        label: 'You',
        badgeClass: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300',
      };
    case 'shared':
      return {
        label: 'Shared user',
        badgeClass: 'border-amber-500/30 bg-amber-500/15 text-amber-300',
      };
    case 'api_token':
      return {
        label: 'API app',
        badgeClass: 'border-sky-500/30 bg-sky-500/15 text-sky-300',
      };
    case 'mcp':
      return {
        label: 'AI assistant',
        badgeClass: 'border-violet-500/30 bg-violet-500/15 text-violet-300',
      };
    case 'system':
      return {
        label: 'Automatic',
        badgeClass: 'border-slate-700 bg-slate-800/90 text-slate-300',
      };
  }
}

function getActorPhrase(kind: SourceKind, actorLabel: string | null): string {
  const cleanLabel = actorLabel?.trim() || null;
  switch (kind) {
    case 'self':
      return 'You';
    case 'shared':
      return cleanLabel ?? 'A shared user';
    case 'api_token':
      return `API app "${cleanLabel ?? 'API token'}"`;
    case 'mcp':
      return `AI assistant "${cleanLabel ?? 'MCP'}"`;
    case 'system':
      return 'OpenFlow automatically';
  }
}

function extractFallbackDetails(diff: Record<string, unknown>): AuditDetailItem[] {
  const details: AuditDetailItem[] = [];
  for (const [key, rawValue] of Object.entries(diff)) {
    if (key.endsWith('_id') || key === 'id') continue;
    if (rawValue === null || rawValue === undefined) continue;

    const label = humanizeSlug(key);

    if (typeof rawValue === 'string') {
      const trimmed = rawValue.trim();
      if (!trimmed || isUuidString(trimmed)) continue;
      details.push({ label, value: trimmed });
    } else if (typeof rawValue === 'number' && Number.isFinite(rawValue)) {
      details.push({ label, value: String(rawValue) });
    } else if (typeof rawValue === 'boolean') {
      details.push({ label, value: rawValue ? 'Yes' : 'No' });
    } else if (Array.isArray(rawValue)) {
      const readable = rawValue
        .filter((v): v is string | number => typeof v === 'string' || typeof v === 'number')
        .map((v) => String(v).trim())
        .filter((v) => v.length > 0 && !isUuidString(v));
      if (readable.length > 0) {
        details.push({ label, value: readable.join(', ') });
      } else if (rawValue.length > 0) {
        details.push({ label, value: `${rawValue.length} items` });
      }
    }
  }
  return details;
}

function extractTransactionDetails(diff: Record<string, unknown>): AuditDetailItem[] {
  const details: AuditDetailItem[] = [];
  const changedFields: string[] = [];

  if ('category_id' in diff) {
    changedFields.push('Category');
  }
  const kind = readString(diff, 'kind');
  if (kind) {
    changedFields.push('Type');
    details.push({
      label: 'Type',
      value: KIND_LABELS[kind.toLowerCase()] ?? humanizeSlug(kind),
    });
  }
  const locked = readBoolean(diff, 'is_category_locked');
  if (locked !== null) {
    changedFields.push('Category lock');
    details.push({
      label: 'Category lock',
      value: locked ? 'Locked' : 'Unlocked',
    });
  }
  const notes = readString(diff, 'notes');
  if (notes) {
    changedFields.push('Note');
    details.push({ label: 'Note', value: notes });
  }
  const merchant = readString(diff, 'merchant_name');
  if (merchant) {
    changedFields.push('Merchant');
    details.push({ label: 'Merchant', value: merchant });
  }
  if (changedFields.length > 0) {
    details.push({
      label: 'Changed fields',
      value: changedFields.join(', '),
    });
  }
  return details;
}

function extractRuleDetails(diff: Record<string, unknown>): AuditDetailItem[] {
  const details: AuditDetailItem[] = [];
  const name = readString(diff, 'name');
  if (name) details.push({ label: 'Rule', value: name });

  const targetKind = readString(diff, 'target_kind');
  if (targetKind) {
    details.push({
      label: 'Type',
      value: KIND_LABELS[targetKind.toLowerCase()] ?? humanizeSlug(targetKind),
    });
  }
  const priority = readNumber(diff, 'priority');
  if (priority !== null) {
    details.push({ label: 'Priority', value: String(priority) });
  }
  const isActive = readBoolean(diff, 'is_active');
  if (isActive !== null) {
    details.push({ label: 'Status', value: isActive ? 'Active' : 'Paused' });
  }
  const evaluated = readNumber(diff, 'evaluated_count');
  const matched = readNumber(diff, 'matched_count');
  const updated = readNumber(diff, 'updated_count');
  if (evaluated !== null) {
    details.push({ label: 'Checked', value: `${evaluated} transactions` });
  }
  if (matched !== null) {
    details.push({ label: 'Matched', value: `${matched} transactions` });
  }
  if (updated !== null) {
    details.push({ label: 'Updated', value: `${updated} transactions` });
  }
  return details;
}

function extractCategoryDetails(diff: Record<string, unknown>): AuditDetailItem[] {
  const details: AuditDetailItem[] = [];
  const name = readString(diff, 'name');
  if (name) details.push({ label: 'Category', value: name });

  const kind = readString(diff, 'kind');
  if (kind) {
    details.push({
      label: 'Type',
      value: KIND_LABELS[kind.toLowerCase()] ?? humanizeSlug(kind),
    });
  }
  const archived = readBoolean(diff, 'is_archived');
  if (archived !== null) {
    details.push({ label: 'Archived', value: archived ? 'Yes' : 'No' });
  }
  return details;
}

function extractBudgetDetails(diff: Record<string, unknown>): AuditDetailItem[] {
  const details: AuditDetailItem[] = [];
  const name = readString(diff, 'name');
  if (name) details.push({ label: 'Plan', value: name });

  const cycleStartDay = readNumber(diff, 'cycle_start_day');
  if (cycleStartDay !== null) {
    details.push({
      label: 'Cycle start',
      value: `Day ${cycleStartDay} of each month`,
    });
  }
  const incomeBasis = readString(diff, 'income_basis');
  if (incomeBasis) {
    details.push({
      label: 'Income basis',
      value:
        incomeBasis === 'actual'
          ? 'Actual income'
          : incomeBasis === 'expected'
            ? 'Expected monthly income'
            : humanizeSlug(incomeBasis),
    });
  }
  const expectedMinor = readNumber(diff, 'expected_monthly_income_minor');
  if (expectedMinor !== null) {
    details.push({
      label: 'Expected income',
      value: formatPlainAmount(expectedMinor),
    });
  }
  const periodStart = readString(diff, 'period_start');
  const periodEnd = readString(diff, 'period_end');
  if (periodStart && periodEnd) {
    details.push({ label: 'Period', value: `${periodStart} – ${periodEnd}` });
  }
  const overrideMinor = readNumber(diff, 'income_override_minor');
  if (overrideMinor !== null) {
    details.push({
      label: 'Income override',
      value: formatPlainAmount(overrideMinor),
    });
  }
  if (Array.isArray(diff.buckets) && diff.buckets.length > 0) {
    const bucketSummaries = diff.buckets
      .map((entry) => {
        if (!isPlainRecord(entry)) return null;
        const bucketName = readString(entry, 'name');
        const targetBps = readNumber(entry, 'target_bps');
        if (bucketName && targetBps !== null) {
          return `${bucketName} (${formatBpsPercent(targetBps)})`;
        }
        return bucketName;
      })
      .filter((entry): entry is string => Boolean(entry));

    details.push({
      label: 'Buckets',
      value:
        bucketSummaries.length > 0
          ? bucketSummaries.join(' · ')
          : `${diff.buckets.length} buckets updated`,
    });
  }
  return details;
}

function extractRecurringDetails(diff: Record<string, unknown>): AuditDetailItem[] {
  const details: AuditDetailItem[] = [];
  const name = readString(diff, 'name');
  if (name) details.push({ label: 'Item', value: name });

  const kind = readString(diff, 'kind');
  if (kind) {
    details.push({
      label: 'Type',
      value: KIND_LABELS[kind.toLowerCase()] ?? humanizeSlug(kind),
    });
  }
  const amountMinor = readNumber(diff, 'expected_amount_minor');
  const currency = readString(diff, 'currency');
  if (amountMinor !== null && currency) {
    details.push({
      label: 'Amount',
      value: formatMinorAmount(amountMinor, currency),
    });
  } else if (currency) {
    details.push({ label: 'Currency', value: currency.toUpperCase() });
  }
  const frequency = readString(diff, 'frequency');
  if (frequency) {
    details.push({ label: 'Frequency', value: humanizeSlug(frequency) });
  }
  return details;
}

function extractBankDetails(diff: Record<string, unknown>): AuditDetailItem[] {
  const details: AuditDetailItem[] = [];
  const bankName = readString(diff, 'aspsp_name');
  if (bankName) details.push({ label: 'Bank', value: bankName });

  const country = readString(diff, 'aspsp_country');
  if (country) details.push({ label: 'Country', value: country.toUpperCase() });

  const accountsCount = readNumber(diff, 'accounts_count');
  if (accountsCount !== null) {
    details.push({
      label: 'Accounts',
      value: `${accountsCount} ${accountsCount === 1 ? 'account' : 'accounts'}`,
    });
  }
  const trigger = readString(diff, 'trigger');
  if (trigger) {
    details.push({ label: 'Trigger', value: humanizeSlug(trigger) });
  }
  const inserted = readNumber(diff, 'inserted_count');
  if (inserted !== null) {
    details.push({
      label: 'New transactions',
      value: String(inserted),
    });
  }
  const updated = readNumber(diff, 'updated_count');
  if (updated !== null) {
    details.push({
      label: 'Updated transactions',
      value: String(updated),
    });
  }
  return details;
}

function extractAccountDetails(diff: Record<string, unknown>): AuditDetailItem[] {
  const details: AuditDetailItem[] = [];
  const displayName = readString(diff, 'display_name');
  if (displayName) details.push({ label: 'Account', value: displayName });

  const accountType = readString(diff, 'account_type');
  if (accountType) {
    details.push({ label: 'Account type', value: humanizeSlug(accountType) });
  }
  const inBudget = readBoolean(diff, 'include_in_budget');
  if (inBudget !== null) {
    details.push({ label: 'Included in budget', value: inBudget ? 'Yes' : 'No' });
  }
  const inSafe = readBoolean(diff, 'include_in_safe_to_spend');
  if (inSafe !== null) {
    details.push({
      label: 'Included in Safe-to-Spend',
      value: inSafe ? 'Yes' : 'No',
    });
  }
  return details;
}

function extractShareDetails(diff: Record<string, unknown>): AuditDetailItem[] {
  const details: AuditDetailItem[] = [];
  const email = readString(diff, 'shared_with_email');
  if (email) details.push({ label: 'Shared with', value: email });

  const permission = readString(diff, 'permission');
  if (permission) {
    details.push({
      label: 'Permission',
      value: formatPermissionValue(permission),
    });
  }
  return details;
}

function extractProfileDetails(diff: Record<string, unknown>): AuditDetailItem[] {
  const details: AuditDetailItem[] = [];
  const displayName = readString(diff, 'display_name');
  if (displayName) details.push({ label: 'Display name', value: displayName });

  const baseCurrency = readString(diff, 'base_currency');
  if (baseCurrency) {
    details.push({ label: 'Currency', value: baseCurrency.toUpperCase() });
  }
  const currencyChanged = readBoolean(diff, 'currency_changed');
  if (currencyChanged !== null) {
    details.push({
      label: 'Currency changed',
      value: currencyChanged ? 'Yes' : 'No',
    });
  }
  return details;
}

function extractWebhookDetails(diff: Record<string, unknown>): AuditDetailItem[] {
  const details: AuditDetailItem[] = [];
  const name = readString(diff, 'name');
  if (name) details.push({ label: 'Webhook', value: name });

  const url = readString(diff, 'url');
  if (url) details.push({ label: 'Destination', value: url });

  const isActive = readBoolean(diff, 'is_active');
  if (isActive !== null) {
    details.push({ label: 'Status', value: isActive ? 'Active' : 'Paused' });
  }
  const events = readStringArray(diff, 'events');
  if (events.length > 0) {
    details.push({
      label: 'Events',
      value: events.map((ev) => humanizeSlug(ev)).join(', '),
    });
  }
  return details;
}

function extractTokenDetails(diff: Record<string, unknown>): AuditDetailItem[] {
  const details: AuditDetailItem[] = [];
  const name = readString(diff, 'name');
  if (name) details.push({ label: 'Token', value: name });

  const scopes = readStringArray(diff, 'scopes');
  if (scopes.length > 0) {
    details.push({
      label: 'Permissions',
      value: scopes
        .map((scope) => SCOPE_LABELS[scope] ?? humanizeSlug(scope))
        .join(', '),
    });
  }
  return details;
}

function extractSecurityDetails(diff: Record<string, unknown>): AuditDetailItem[] {
  const details: AuditDetailItem[] = [];
  const revokedCount =
    readNumber(diff, 'revoked_count') ??
    readNumber(diff, 'revoked_other_sessions') ??
    readNumber(diff, 'revoked_sessions');
  if (revokedCount !== null) {
    details.push({
      label: 'Sessions signed out',
      value: String(revokedCount),
    });
  }
  const email = readString(diff, 'email');
  if (email) details.push({ label: 'Email', value: email });

  const expiresInDays = readNumber(diff, 'expires_in_days');
  if (expiresInDays !== null) {
    details.push({ label: 'Expires in', value: `${expiresInDays} days` });
  }
  return details;
}

function extractFxDetails(diff: Record<string, unknown>): AuditDetailItem[] {
  const details: AuditDetailItem[] = [];
  const source = readString(diff, 'source');
  if (source) details.push({ label: 'Source', value: source });

  const upserted = readNumber(diff, 'upserted_count');
  if (upserted !== null) {
    details.push({ label: 'Rates updated', value: String(upserted) });
  }
  const revalued = readNumber(diff, 'revalued_transactions_count');
  if (revalued !== null) {
    details.push({
      label: 'Transactions revalued',
      value: String(revalued),
    });
  }
  const rateDate = readString(diff, 'latest_rate_date');
  if (rateDate) details.push({ label: 'Rate date', value: rateDate });
  return details;
}

/**
 * Converts a raw audit log entry into plain, human-friendly text, badge, icon, and details.
 */
export function describeAuditEntry(
  item: AuditLogItem,
  currentUserId?: string,
): AuditEntryDescription {
  const sourceKind = resolveSourceKind(item, currentUserId);
  const sourceBadge = getSourceBadge(sourceKind);
  const actorPhrase = getActorPhrase(sourceKind, item.actor_label);
  const diff = isPlainRecord(item.diff) ? item.diff : null;
  const action = item.action.trim().toLowerCase();

  // Access & reads
  if (action === 'workspace.viewed') {
    const permission = readString(diff, 'permission');
    const path = readString(diff, 'path');
    const details: AuditDetailItem[] = [];
    if (permission) {
      details.push({
        label: 'Permission',
        value: formatPermissionValue(permission),
      });
    }
    if (path) {
      details.push({
        label: 'Section',
        value: describeApiPath(path).resourceLabel,
      });
    }
    return {
      title: `${actorPhrase} viewed your finances`,
      sourceBadge,
      icon: <Eye className="h-4 w-4" />,
      iconContainerClass: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
      details,
    };
  }

  if (action === 'api.read') {
    const path = readString(diff, 'path');
    const method = readString(diff, 'method');
    const { noun, resourceLabel } = describeApiPath(path);
    const appName = item.actor_label?.trim() || 'API token';
    const details: AuditDetailItem[] = [{ label: 'Resource', value: resourceLabel }];
    if (method) {
      details.push({
        label: 'Access',
        value: method.toUpperCase() === 'GET' ? 'Read-only' : method.toUpperCase(),
      });
    }
    return {
      title: `API app "${appName}" read your ${noun}`,
      sourceBadge,
      icon: <KeyRound className="h-4 w-4" />,
      iconContainerClass: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
      details,
    };
  }

  if (action === 'mcp.tool_called') {
    const rawTool = readString(diff, 'tool');
    const friendlyTool = rawTool
      ? (MCP_TOOL_LABELS[rawTool] ?? humanizeSlug(rawTool))
      : 'a tool';
    const assistantName = item.actor_label?.trim() || 'MCP';
    return {
      title: `AI assistant "${assistantName}" used "${friendlyTool}"`,
      sourceBadge,
      icon: <Bot className="h-4 w-4" />,
      iconContainerClass: 'border-violet-500/30 bg-violet-500/10 text-violet-300',
      details: rawTool ? [{ label: 'Tool', value: friendlyTool }] : [],
    };
  }

  if (action === 'mcp.resource_read') {
    const uri = readString(diff, 'uri');
    const friendlyResource = uri
      ? (MCP_RESOURCE_LABELS[uri] ??
        humanizeSlug(uri.replace(/^openflow:\/\//i, '')))
      : 'a resource';
    const assistantName = item.actor_label?.trim() || 'MCP';
    return {
      title: `AI assistant "${assistantName}" read "${friendlyResource}"`,
      sourceBadge,
      icon: <Bot className="h-4 w-4" />,
      iconContainerClass: 'border-violet-500/30 bg-violet-500/10 text-violet-300',
      details: uri ? [{ label: 'Resource', value: friendlyResource }] : [],
    };
  }

  // Transactions
  if (action === 'transaction.updated' || action.startsWith('transaction.')) {
    const verb = action.endsWith('.created')
      ? 'added'
      : action.endsWith('.deleted')
        ? 'removed'
        : 'updated';
    return {
      title: `${actorPhrase} ${verb} a transaction`,
      sourceBadge,
      icon: <ArrowLeftRight className="h-4 w-4" />,
      iconContainerClass: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
      details: diff ? extractTransactionDetails(diff) : [],
    };
  }

  // Categorization rules
  if (
    action.startsWith('rule.') ||
    action.startsWith('categorization_rule.') ||
    action.startsWith('categorization.')
  ) {
    let verb = 'updated';
    if (action.endsWith('.created')) verb = 'created';
    else if (action.endsWith('.deleted')) verb = 'removed';
    else if (action.endsWith('.applied')) verb = 'applied';

    const noun =
      action === 'categorization.applied'
        ? 'categorization rules'
        : 'a categorization rule';

    return {
      title: `${actorPhrase} ${verb} ${noun}`,
      sourceBadge,
      icon: <SlidersHorizontal className="h-4 w-4" />,
      iconContainerClass: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
      details: diff ? extractRuleDetails(diff) : [],
    };
  }

  // Categories
  if (action.startsWith('category.')) {
    const verb = action.endsWith('.created')
      ? 'created'
      : action.endsWith('.deleted')
        ? 'deleted'
        : 'updated';
    return {
      title: `${actorPhrase} ${verb} a category`,
      sourceBadge,
      icon: <Tag className="h-4 w-4" />,
      iconContainerClass: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
      details: diff ? extractCategoryDetails(diff) : [],
    };
  }

  // Budget
  if (
    action.startsWith('budget.') ||
    action.startsWith('budget_plan.') ||
    action.startsWith('budget_buckets.') ||
    action.startsWith('budget_period.')
  ) {
    return {
      title: `${actorPhrase} updated your budget`,
      sourceBadge,
      icon: <PieChart className="h-4 w-4" />,
      iconContainerClass: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
      details: diff ? extractBudgetDetails(diff) : [],
    };
  }

  // FX rates
  if (action.startsWith('fx_rates.') || action.startsWith('exchange_rate.')) {
    return {
      title: `${actorPhrase} refreshed exchange rates`,
      sourceBadge,
      icon: <Globe className="h-4 w-4" />,
      iconContainerClass: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
      details: diff ? extractFxDetails(diff) : [],
    };
  }

  // Recurring items
  if (action.startsWith('recurring_item.')) {
    const verb = action.endsWith('.created')
      ? 'created'
      : action.endsWith('.deleted')
        ? 'removed'
        : 'updated';
    return {
      title: `${actorPhrase} ${verb} a recurring item`,
      sourceBadge,
      icon: <Repeat className="h-4 w-4" />,
      iconContainerClass: 'border-violet-500/30 bg-violet-500/10 text-violet-300',
      details: diff ? extractRecurringDetails(diff) : [],
    };
  }

  // Bank connections & sync
  if (action.startsWith('bank_connection.') || action.startsWith('sync.')) {
    let verb = 'synced';
    if (action.endsWith('.connected') || action.endsWith('.created')) {
      verb = 'connected';
    } else if (action.endsWith('.deleted') || action.endsWith('.disconnected')) {
      verb = 'disconnected';
    }
    return {
      title: `${actorPhrase} ${verb} a bank`,
      sourceBadge,
      icon: <Link2 className="h-4 w-4" />,
      iconContainerClass: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
      details: diff ? extractBankDetails(diff) : [],
    };
  }

  // Accounts
  if (action.startsWith('account.')) {
    const verb = action.endsWith('.created')
      ? 'added'
      : action.endsWith('.deleted')
        ? 'removed'
        : 'updated';
    return {
      title: `${actorPhrase} ${verb} an account`,
      sourceBadge,
      icon: <Landmark className="h-4 w-4" />,
      iconContainerClass: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
      details: diff ? extractAccountDetails(diff) : [],
    };
  }

  // Workspace sharing
  if (action.startsWith('workspace_share.') || action.startsWith('share.')) {
    return {
      title: `${actorPhrase} updated workspace sharing`,
      sourceBadge,
      icon: <Users className="h-4 w-4" />,
      iconContainerClass: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
      details: diff ? extractShareDetails(diff) : [],
    };
  }

  // Profile & avatar
  if (action === 'profile.email_change_requested') {
    return {
      title: `${actorPhrase} requested an email address change`,
      sourceBadge,
      icon: <User className="h-4 w-4" />,
      iconContainerClass: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
      details: diff ? extractProfileDetails(diff) : [],
    };
  }
  if (action === 'profile.email_changed') {
    return {
      title: `${actorPhrase} updated their email address`,
      sourceBadge,
      icon: <User className="h-4 w-4" />,
      iconContainerClass: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
      details: diff ? extractProfileDetails(diff) : [],
    };
  }
  if (action === 'profile.email_change_cancelled') {
    return {
      title: `${actorPhrase} cancelled a pending email change`,
      sourceBadge,
      icon: <User className="h-4 w-4" />,
      iconContainerClass: 'border-slate-700 bg-slate-800 text-slate-300',
      details: [],
    };
  }
  if (action.startsWith('profile.') || action.startsWith('avatar.')) {
    return {
      title: `${actorPhrase} updated profile settings`,
      sourceBadge,
      icon: <User className="h-4 w-4" />,
      iconContainerClass: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
      details: diff ? extractProfileDetails(diff) : [],
    };
  }

  // Webhooks
  if (action.startsWith('webhook.')) {
    const verb = action.endsWith('.created')
      ? 'created'
      : action.endsWith('.deleted')
        ? 'deleted'
        : 'updated';
    return {
      title: `${actorPhrase} ${verb} a webhook`,
      sourceBadge,
      icon: <Webhook className="h-4 w-4" />,
      iconContainerClass: 'border-violet-500/30 bg-violet-500/10 text-violet-300',
      details: diff ? extractWebhookDetails(diff) : [],
    };
  }

  // API tokens
  if (action.startsWith('api_token.') || action.startsWith('token.')) {
    const verb = action.endsWith('.created')
      ? 'created'
      : action.endsWith('.revoked') || action.endsWith('.deleted')
        ? 'revoked'
        : 'updated';
    return {
      title: `${actorPhrase} ${verb} an API token`,
      sourceBadge,
      icon: <KeyRound className="h-4 w-4" />,
      iconContainerClass: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
      details: diff ? extractTokenDetails(diff) : [],
    };
  }

  // Security, sessions, auth, TOTP, password
  if (
    action.startsWith('security.') ||
    action.startsWith('session.') ||
    action.startsWith('auth.') ||
    action.startsWith('totp.') ||
    action.startsWith('password.')
  ) {
    return {
      title: `${actorPhrase} updated security or signed in`,
      sourceBadge,
      icon: <ShieldCheck className="h-4 w-4" />,
      iconContainerClass: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
      details: diff ? extractSecurityDetails(diff) : [],
    };
  }

  // Invitations
  if (action.includes('invitation')) {
    const verb = action.endsWith('created')
      ? 'created'
      : action.endsWith('revoked')
        ? 'revoked'
        : 'updated';
    return {
      title: `${actorPhrase} ${verb} an account invitation`,
      sourceBadge,
      icon: <Users className="h-4 w-4" />,
      iconContainerClass: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
      details: diff ? extractSecurityDetails(diff) : [],
    };
  }

  // Fallback for any unknown action: friendly actor + humanized sentence without dots or underscores
  const humanizedAction = humanizeSlug(item.action, false);
  return {
    title: `${actorPhrase} ${humanizedAction || 'performed an action'}`,
    sourceBadge,
    icon: <History className="h-4 w-4" />,
    iconContainerClass: 'border-slate-700 bg-slate-800/80 text-slate-300',
    details: diff ? extractFallbackDetails(diff) : [],
  };
}

function formatExactTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  }).format(date);
}

function isSameCalendarDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function formatRelativeTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;

  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffSeconds = Math.floor(diffMs / 1000);

  if (diffSeconds < 60) {
    return 'Just now';
  }

  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) {
    return `${diffMinutes} ${diffMinutes === 1 ? 'minute' : 'minutes'} ago`;
  }

  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24 && isSameCalendarDay(date, now)) {
    return `${diffHours} ${diffHours === 1 ? 'hour' : 'hours'} ago`;
  }

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (isSameCalendarDay(date, yesterday)) {
    return 'Yesterday';
  }

  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

export function AuditLogsPanel({ currentUserId }: AuditLogsPanelProps) {
  const [sourceFilter, setSourceFilter] = useState('');
  const [activityFilter, setActivityFilter] = useState('');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const [extraItems, setExtraItems] = useState<AuditLogItem[]>([]);
  const [extraCursor, setExtraCursor] = useState<string | null>(null);
  const [hasLoadedMore, setHasLoadedMore] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);

  const apiActorType =
    sourceFilter === 'self' || sourceFilter === 'shared'
      ? 'user'
      : sourceFilter || undefined;

  const auditQuery = useQuery({
    queryKey: ['audit-logs', sourceFilter, activityFilter],
    queryFn: () =>
      api.listAuditLogs({
        actor_type: apiActorType,
        entity_type: activityFilter || undefined,
        limit: PAGE_LIMIT,
      }),
  });

  function resetPagination() {
    setExtraItems([]);
    setExtraCursor(null);
    setHasLoadedMore(false);
    setLoadMoreError(null);
    setExpandedIds({});
  }

  function handleSourceChange(nextSource: string) {
    setSourceFilter(nextSource);
    resetPagination();
  }

  function handleActivityChange(nextActivity: string) {
    setActivityFilter(nextActivity);
    resetPagination();
  }

  function handleRefresh() {
    resetPagination();
    void auditQuery.refetch();
  }

  const baseItems = auditQuery.data?.items ?? [];
  const mergedItems = useMemo(() => {
    if (extraItems.length === 0) return baseItems;
    const baseIds = new Set(baseItems.map((item) => item.id));
    return [
      ...baseItems,
      ...extraItems.filter((extra) => !baseIds.has(extra.id)),
    ];
  }, [baseItems, extraItems]);

  const visibleItems = useMemo(() => {
    if (sourceFilter === 'self') {
      return mergedItems.filter(
        (item) =>
          item.actor_type === 'user' &&
          (!currentUserId || item.actor_id === currentUserId),
      );
    }
    if (sourceFilter === 'shared') {
      return mergedItems.filter(
        (item) =>
          item.actor_type === 'user' &&
          Boolean(currentUserId) &&
          item.actor_id !== currentUserId,
      );
    }
    return mergedItems;
  }, [mergedItems, sourceFilter, currentUserId]);

  const nextCursor = hasLoadedMore
    ? extraCursor
    : (auditQuery.data?.next_cursor ?? null);

  async function handleLoadMore() {
    if (!nextCursor || isLoadingMore) return;
    setIsLoadingMore(true);
    setLoadMoreError(null);
    try {
      const response = await api.listAuditLogs({
        actor_type: apiActorType,
        entity_type: activityFilter || undefined,
        cursor: nextCursor,
        limit: PAGE_LIMIT,
      });
      setExtraItems((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        const appended = response.items.filter((item) => !seen.has(item.id));
        return [...prev, ...appended];
      });
      setExtraCursor(response.next_cursor);
      setHasLoadedMore(true);
    } catch (err) {
      setLoadMoreError(getErrorMessage(err));
    } finally {
      setIsLoadingMore(false);
    }
  }

  function toggleDetails(id: string) {
    setExpandedIds((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  }

  return (
    <div className="space-y-4">
      {/* Filter bar */}
      <section className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-slate-900/70 p-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="grid flex-1 gap-3 sm:max-w-xl sm:grid-cols-2">
          <div>
            <label
              htmlFor="audit-source-filter"
              className="mb-1.5 block text-xs font-medium text-slate-300"
            >
              Who / Source
            </label>
            <SelectDropdown
              id="audit-source-filter"
              ariaLabel="Filter by who or source"
              value={sourceFilter}
              onChange={handleSourceChange}
              options={SOURCE_OPTIONS}
            />
          </div>

          <div>
            <label
              htmlFor="audit-activity-filter"
              className="mb-1.5 block text-xs font-medium text-slate-300"
            >
              Activity
            </label>
            <SelectDropdown
              id="audit-activity-filter"
              ariaLabel="Filter by activity"
              value={activityFilter}
              onChange={handleActivityChange}
              options={ACTIVITY_OPTIONS}
              searchable
              searchPlaceholder="Search activity…"
            />
          </div>
        </div>

        <button
          type="button"
          onClick={handleRefresh}
          disabled={auditQuery.isFetching}
          className="inline-flex w-fit items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/70 px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-800 disabled:opacity-60"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${auditQuery.isFetching ? 'animate-spin' : ''}`}
          />
          <span>Refresh</span>
        </button>
      </section>

      {/* Activity list */}
      <section className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/70">
        {auditQuery.isLoading ? (
          <div className="flex items-center justify-center gap-2.5 py-16 text-sm text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
            <span>Loading recent activity…</span>
          </div>
        ) : auditQuery.isError ? (
          <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
            <ShieldAlert className="h-8 w-8 text-rose-400" />
            <p className="mt-3 text-sm font-medium text-slate-200">
              Unable to load activity
            </p>
            <p className="mt-1 text-xs text-slate-400">
              {getErrorMessage(auditQuery.error)}
            </p>
            <button
              type="button"
              onClick={handleRefresh}
              className="mt-4 rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
            >
              Try again
            </button>
          </div>
        ) : visibleItems.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-slate-800 bg-slate-950 text-slate-500">
              <History className="h-5 w-5" />
            </div>
            <h2 className="mt-4 text-sm font-semibold text-slate-200">
              No activity found
            </h2>
            <p className="mt-1 max-w-sm text-xs text-slate-400">
              {nextCursor
                ? 'No matching entries in the events loaded so far. You can load older activity below.'
                : 'Changes you make, shared workspace visits, and connected app or AI assistant reads will show up here.'}
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-800/80">
            {visibleItems.map((item) => {
              const entry = describeAuditEntry(item, currentUserId);
              const isExpanded = Boolean(expandedIds[item.id]);
              const hasDetails = entry.details.length > 0;

              return (
                <li
                  key={item.id}
                  className="p-4 transition hover:bg-slate-900 sm:px-6"
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex min-w-0 flex-1 items-start gap-3.5">
                      <div
                        className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${entry.iconContainerClass}`}
                      >
                        {entry.icon}
                      </div>

                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-slate-100">
                          {entry.title}
                        </p>

                        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-400">
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${entry.sourceBadge.badgeClass}`}
                          >
                            {entry.sourceBadge.label}
                          </span>
                          <span aria-hidden="true" className="text-slate-600">
                            ·
                          </span>
                          <time
                            dateTime={item.created_at}
                            title={formatExactTimestamp(item.created_at)}
                            className="text-slate-400"
                          >
                            {formatRelativeTimestamp(item.created_at)}
                          </time>
                        </div>
                      </div>
                    </div>

                    {hasDetails && (
                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        onClick={() => toggleDetails(item.id)}
                        className="inline-flex w-fit shrink-0 items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/60 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-600 hover:bg-slate-800 hover:text-slate-100"
                      >
                        <span>{isExpanded ? 'Hide details' : 'Show details'}</span>
                        <ChevronDown
                          className={`h-3.5 w-3.5 transition-transform duration-200 ${
                            isExpanded ? 'rotate-180' : ''
                          }`}
                        />
                      </button>
                    )}
                  </div>

                  {hasDetails && (
                    <Collapsible open={isExpanded}>
                      <div className="pt-3 sm:pl-12">
                        <dl className="grid gap-x-6 gap-y-2.5 rounded-lg border border-slate-800/80 bg-slate-950/70 px-4 py-3 sm:grid-cols-2 lg:grid-cols-3">
                          {entry.details.map((detail) => (
                            <div
                              key={`${detail.label}-${detail.value}`}
                              className="min-w-0"
                            >
                              <dt className="text-[11px] font-medium text-slate-400">
                                {detail.label}
                              </dt>
                              <dd
                                className="mt-0.5 truncate text-xs text-slate-200"
                                title={detail.value}
                              >
                                {detail.value}
                              </dd>
                            </div>
                          ))}
                        </dl>
                      </div>
                    </Collapsible>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {loadMoreError && (
          <div className="border-t border-slate-800 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200">
            {loadMoreError}
          </div>
        )}

        {nextCursor && (
          <div className="flex justify-center border-t border-slate-800/80 bg-slate-950/40 px-4 py-3">
            <button
              type="button"
              onClick={() => void handleLoadMore()}
              disabled={isLoadingMore}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800 px-4 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-60"
            >
              {isLoadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{isLoadingMore ? 'Loading more…' : 'Load more'}</span>
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
