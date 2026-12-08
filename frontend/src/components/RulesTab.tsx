import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  ArchiveRestore,
  CheckCircle2,
  Loader2,
  Pencil,
  Play,
  Plus,
  Tags,
  Trash2,
  X,
} from 'lucide-react';
import { type FormEvent, useMemo, useState } from 'react';
import {
  type CategorizationRule,
  type CategorizationRunSummary,
  type CategoryItem,
  type CreateCategoryRequest,
  type CreateRuleRequest,
  type RuleConditions,
  type UpdateCategoryRequest,
  type UpdateRuleRequest,
  api,
} from '../lib/api';
import { formatRuleConditionChips, getErrorMessage } from '../lib/format';

const CATEGORY_KINDS = [
  { value: 'expense', label: 'Expense' },
  { value: 'income', label: 'Income' },
  { value: 'transfer', label: 'Transfer' },
] as const;

const TARGET_KINDS = [
  { value: '', label: 'Keep existing kind' },
  { value: 'expense', label: 'Expense' },
  { value: 'income', label: 'Income' },
  { value: 'transfer', label: 'Transfer' },
  { value: 'ignored', label: 'Ignored' },
] as const;

const COLOR_PRESETS = [
  '#10b981',
  '#38bdf8',
  '#f59e0b',
  '#f43f5e',
  '#a78bfa',
  '#fb7185',
  '#2dd4bf',
  '#94a3b8',
];

interface RuleFormState {
  name: string;
  priority: string;
  targetCategoryId: string;
  targetKind: string;
  merchantExact: string;
  merchantContains: string;
  counterpartyIban: string;
  remittanceContains: string;
  remittanceRegex: string;
  mcc: string;
  direction: string;
  minAmountMajor: string;
  maxAmountMajor: string;
  accountId: string;
  applyToExisting: boolean;
}

function emptyRuleForm(): RuleFormState {
  return {
    name: '',
    priority: '100',
    targetCategoryId: '',
    targetKind: '',
    merchantExact: '',
    merchantContains: '',
    counterpartyIban: '',
    remittanceContains: '',
    remittanceRegex: '',
    mcc: '',
    direction: '',
    minAmountMajor: '',
    maxAmountMajor: '',
    accountId: '',
    applyToExisting: true,
  };
}

function ruleToFormState(rule: CategorizationRule): RuleFormState {
  const c = rule.conditions;
  return {
    name: rule.name,
    priority: String(rule.priority),
    targetCategoryId: rule.target_category_id ?? '',
    targetKind: rule.target_kind ?? '',
    merchantExact: c.merchant_exact ?? '',
    merchantContains: c.merchant_contains ?? '',
    counterpartyIban: c.counterparty_iban ?? '',
    remittanceContains: c.remittance_contains ?? '',
    remittanceRegex: c.remittance_regex ?? '',
    mcc: c.mcc ?? '',
    direction: c.direction ?? '',
    minAmountMajor:
      c.min_amount_minor !== null && c.min_amount_minor !== undefined
        ? String(c.min_amount_minor / 100)
        : '',
    maxAmountMajor:
      c.max_amount_minor !== null && c.max_amount_minor !== undefined
        ? String(c.max_amount_minor / 100)
        : '',
    accountId: c.account_id ?? '',
    applyToExisting: false,
  };
}

function parseMajorToMinor(raw: string): number | null {
  const trimmed = raw.trim().replace(',', '.');
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    throw new Error(`Invalid amount "${raw}"`);
  }
  return Math.round(num * 100);
}

function buildConditionsFromForm(form: RuleFormState): RuleConditions {
  const conditions: RuleConditions = {};
  if (form.merchantExact.trim()) {
    conditions.merchant_exact = form.merchantExact.trim();
  }
  if (form.merchantContains.trim()) {
    conditions.merchant_contains = form.merchantContains.trim();
  }
  if (form.counterpartyIban.trim()) {
    conditions.counterparty_iban = form.counterpartyIban.trim();
  }
  if (form.remittanceContains.trim()) {
    conditions.remittance_contains = form.remittanceContains.trim();
  }
  if (form.remittanceRegex.trim()) {
    conditions.remittance_regex = form.remittanceRegex.trim();
  }
  if (form.mcc.trim()) {
    conditions.mcc = form.mcc.trim();
  }
  if (form.direction) {
    conditions.direction = form.direction;
  }
  const minMinor = parseMajorToMinor(form.minAmountMajor);
  if (minMinor !== null) {
    conditions.min_amount_minor = minMinor;
  }
  const maxMinor = parseMajorToMinor(form.maxAmountMajor);
  if (maxMinor !== null) {
    conditions.max_amount_minor = maxMinor;
  }
  if (form.accountId) {
    conditions.account_id = form.accountId;
  }
  return conditions;
}

export function RulesTab() {
  const queryClient = useQueryClient();

  const [runSummary, setRunSummary] = useState<CategorizationRunSummary | null>(
    null,
  );
  const [runSummaryTitle, setRunSummaryTitle] = useState(
    'Categorization Run Complete',
  );

  const [isRuleFormOpen, setIsRuleFormOpen] = useState(false);
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [ruleForm, setRuleForm] = useState<RuleFormState>(emptyRuleForm);
  const [ruleFormError, setRuleFormError] = useState<string | null>(null);
  const [ruleActionError, setRuleActionError] = useState<string | null>(null);

  const [catName, setCatName] = useState('');
  const [catKind, setCatKind] = useState('expense');
  const [catBucketId, setCatBucketId] = useState('');
  const [catColor, setCatColor] = useState('#10b981');
  const [catError, setCatError] = useState<string | null>(null);

  const categoriesQuery = useQuery({
    queryKey: ['categories', true],
    queryFn: () => api.listCategories(true),
  });

  const rulesQuery = useQuery({
    queryKey: ['categorization-rules'],
    queryFn: api.listRules,
  });

  const accountsQuery = useQuery({
    queryKey: ['accounts', true],
    queryFn: () => api.listAccounts(true),
  });

  const categories = categoriesQuery.data?.categories ?? [];
  const buckets = categoriesQuery.data?.buckets ?? [];
  const activeCategories = useMemo(
    () => categories.filter((c) => !c.is_archived),
    [categories],
  );
  const bucketsById = useMemo(
    () => new Map(buckets.map((b) => [b.id, b])),
    [buckets],
  );
  const accountNamesById = useMemo(
    () =>
      new Map(
        (accountsQuery.data ?? []).map((acct) => [
          acct.id,
          acct.display_name || acct.name,
        ]),
      ),
    [accountsQuery.data],
  );

  const applyCategorizationMutation = useMutation({
    mutationFn: api.applyCategorization,
    onSuccess: (summary) => {
      setRunSummaryTitle('Categorization Run Complete');
      setRunSummary(summary);
      void queryClient.invalidateQueries({ queryKey: ['transactions'] });
      void queryClient.invalidateQueries({ queryKey: ['categorization-rules'] });
    },
  });

  const createRuleMutation = useMutation({
    mutationFn: (payload: CreateRuleRequest) => api.createRule(payload),
    onSuccess: (response) => {
      setIsRuleFormOpen(false);
      setEditingRuleId(null);
      setRuleForm(emptyRuleForm());
      setRuleFormError(null);
      if (response.backfill) {
        setRunSummaryTitle(`Rule "${response.rule.name}" Applied`);
        setRunSummary(response.backfill);
      }
      void queryClient.invalidateQueries({ queryKey: ['categorization-rules'] });
      void queryClient.invalidateQueries({ queryKey: ['transactions'] });
    },
    onError: (error) => {
      setRuleFormError(getErrorMessage(error));
    },
  });

  const updateRuleMutation = useMutation({
    mutationFn: ({
      id,
      payload,
    }: {
      id: string;
      payload: UpdateRuleRequest;
    }) => api.updateRule(id, payload),
    onSuccess: () => {
      setIsRuleFormOpen(false);
      setEditingRuleId(null);
      setRuleForm(emptyRuleForm());
      setRuleFormError(null);
      setRuleActionError(null);
      void queryClient.invalidateQueries({ queryKey: ['categorization-rules'] });
    },
    onError: (error) => {
      const msg = getErrorMessage(error);
      if (isRuleFormOpen) {
        setRuleFormError(msg);
      } else {
        setRuleActionError(msg);
      }
    },
  });

  const deleteRuleMutation = useMutation({
    mutationFn: api.deleteRule,
    onMutate: () => setRuleActionError(null),
    onSuccess: (_, deletedId) => {
      if (editingRuleId === deletedId) {
        setEditingRuleId(null);
        setIsRuleFormOpen(false);
        setRuleForm(emptyRuleForm());
      }
      void queryClient.invalidateQueries({ queryKey: ['categorization-rules'] });
    },
    onError: (error) => {
      setRuleActionError(getErrorMessage(error));
    },
  });

  const createCategoryMutation = useMutation({
    mutationFn: (payload: CreateCategoryRequest) => api.createCategory(payload),
    onSuccess: () => {
      setCatName('');
      setCatBucketId('');
      setCatError(null);
      void queryClient.invalidateQueries({ queryKey: ['categories'] });
    },
    onError: (error) => {
      setCatError(getErrorMessage(error));
    },
  });

  const updateCategoryMutation = useMutation({
    mutationFn: ({
      id,
      payload,
    }: {
      id: string;
      payload: UpdateCategoryRequest;
    }) => api.updateCategory(id, payload),
    onMutate: () => setCatError(null),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['categories'] });
      void queryClient.invalidateQueries({ queryKey: ['transactions'] });
      void queryClient.invalidateQueries({ queryKey: ['categorization-rules'] });
    },
    onError: (error) => {
      setCatError(getErrorMessage(error));
    },
  });

  const deleteCategoryMutation = useMutation({
    mutationFn: api.deleteCategory,
    onMutate: () => setCatError(null),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['categories'] });
      void queryClient.invalidateQueries({ queryKey: ['transactions'] });
      void queryClient.invalidateQueries({ queryKey: ['categorization-rules'] });
    },
    onError: (error) => {
      setCatError(getErrorMessage(error));
    },
  });

  function openCreateRuleForm() {
    setEditingRuleId(null);
    setRuleForm(emptyRuleForm());
    setRuleFormError(null);
    setIsRuleFormOpen(true);
  }

  function openEditRuleForm(rule: CategorizationRule) {
    setEditingRuleId(rule.id);
    setRuleForm(ruleToFormState(rule));
    setRuleFormError(null);
    setIsRuleFormOpen(true);
  }

  function closeRuleForm() {
    setIsRuleFormOpen(false);
    setEditingRuleId(null);
    setRuleForm(emptyRuleForm());
    setRuleFormError(null);
  }

  function handleRuleSubmit(event: FormEvent) {
    event.preventDefault();
    setRuleFormError(null);

    const name = ruleForm.name.trim();
    if (!name) {
      setRuleFormError('Rule name is required.');
      return;
    }

    const priority = Number.parseInt(ruleForm.priority.trim() || '100', 10);
    if (!Number.isFinite(priority)) {
      setRuleFormError('Priority must be a valid integer.');
      return;
    }

    let conditions: RuleConditions;
    try {
      conditions = buildConditionsFromForm(ruleForm);
    } catch (err) {
      setRuleFormError(getErrorMessage(err));
      return;
    }

    if (Object.keys(conditions).length === 0) {
      setRuleFormError('Provide at least one match condition.');
      return;
    }

    if (!ruleForm.targetCategoryId && !ruleForm.targetKind) {
      setRuleFormError('Select a target category or target kind.');
      return;
    }

    if (editingRuleId) {
      const payload: UpdateRuleRequest = {
        name,
        priority,
        conditions,
        ...(ruleForm.targetCategoryId
          ? { target_category_id: ruleForm.targetCategoryId }
          : { clear_target_category: true, target_category_id: null }),
        ...(ruleForm.targetKind
          ? { target_kind: ruleForm.targetKind }
          : { clear_target_kind: true, target_kind: null }),
      };
      updateRuleMutation.mutate({ id: editingRuleId, payload });
    } else {
      const payload: CreateRuleRequest = {
        name,
        priority,
        is_active: true,
        conditions,
        target_category_id: ruleForm.targetCategoryId || null,
        target_kind: ruleForm.targetKind || null,
        apply_to_existing: ruleForm.applyToExisting,
      };
      createRuleMutation.mutate(payload);
    }
  }

  function handleCreateCategory(event: FormEvent) {
    event.preventDefault();
    setCatError(null);
    const trimmedName = catName.trim();
    if (!trimmedName) {
      setCatError('Category name is required.');
      return;
    }
    createCategoryMutation.mutate({
      name: trimmedName,
      kind: catKind,
      bucket_id: catBucketId || null,
      color: catColor || null,
    });
  }

  const ruleCategoryOptions = useMemo(() => {
    if (!editingRuleId) return activeCategories;
    const editingRule = rulesQuery.data?.find((r) => r.id === editingRuleId);
    if (
      editingRule?.target_category_id &&
      !activeCategories.some((c) => c.id === editingRule.target_category_id)
    ) {
      return [
        {
          id: editingRule.target_category_id,
          name: editingRule.target_category_name ?? 'Archived category',
        },
        ...activeCategories,
      ];
    }
    return activeCategories;
  }, [activeCategories, editingRuleId, rulesQuery.data]);

  const isRuleMutating =
    createRuleMutation.isPending || updateRuleMutation.isPending;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-50 sm:text-2xl">
            Categories &amp; Rules
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Manage deterministic categorization rules, review degraded rules,
            and organize categories across budget buckets.
          </p>
        </div>

        <button
          type="button"
          onClick={() => applyCategorizationMutation.mutate()}
          disabled={applyCategorizationMutation.isPending}
          className="inline-flex w-fit items-center gap-2 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
        >
          {applyCategorizationMutation.isPending ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Play className="h-3.5 w-3.5" />
          )}
          <span>Re-run Categorization</span>
        </button>
      </div>

      {applyCategorizationMutation.isError && (
        <div className="flex items-start gap-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          <span>{getErrorMessage(applyCategorizationMutation.error)}</span>
        </div>
      )}

      {/* Dismissible Categorization Run Summary Banner */}
      {runSummary && (
        <section className="rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
              <div>
                <h2 className="text-sm font-semibold text-slate-100">
                  {runSummaryTitle}
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Scanned {runSummary.scanned_count} unlocked transactions ·{' '}
                  {runSummary.uncategorized_count} remaining uncategorized
                </p>
              </div>
            </div>
            <button
              type="button"
              aria-label="Dismiss categorization summary"
              onClick={() => setRunSummary(null)}
              className="rounded-lg p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
              <div className="text-[11px] text-slate-400">Transfers Paired</div>
              <div className="mt-0.5 font-mono text-base font-semibold text-sky-300">
                {runSummary.transfers_paired_count}
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
              <div className="text-[11px] text-slate-400">Rule Matched</div>
              <div className="mt-0.5 font-mono text-base font-semibold text-emerald-400">
                {runSummary.rule_matched_count}
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
              <div className="text-[11px] text-slate-400">Learned Auto</div>
              <div className="mt-0.5 font-mono text-base font-semibold text-emerald-300">
                {runSummary.learned_auto_count}
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
              <div className="text-[11px] text-slate-400">
                Flagged for Review
              </div>
              <div className="mt-0.5 font-mono text-base font-semibold text-amber-300">
                {runSummary.review_flagged_count}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Categorization Rules Section */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-100">
              Categorization Rules
            </h2>
            <p className="text-xs text-slate-400">
              Evaluated in ascending priority order before the local statistical
              matcher.
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              if (isRuleFormOpen && !editingRuleId) {
                closeRuleForm();
              } else {
                openCreateRuleForm();
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-emerald-500/40 hover:bg-slate-800 hover:text-emerald-300"
          >
            {isRuleFormOpen && !editingRuleId ? (
              <>
                <X className="h-3.5 w-3.5" />
                <span>Cancel</span>
              </>
            ) : (
              <>
                <Plus className="h-3.5 w-3.5" />
                <span>New Rule</span>
              </>
            )}
          </button>
        </div>

        {/* Create / Edit Rule Form */}
        {isRuleFormOpen && (
          <form
            onSubmit={handleRuleSubmit}
            className="mt-4 space-y-4 rounded-xl border border-slate-800 bg-slate-950/70 p-4"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                {editingRuleId ? 'Edit Rule' : 'Create Rule'}
              </h3>
              <button
                type="button"
                onClick={closeRuleForm}
                aria-label="Close rule form"
                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            {ruleFormError && (
              <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                <span>{ruleFormError}</span>
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="sm:col-span-2">
                <label
                  htmlFor="rule-name"
                  className="mb-1 block text-xs font-medium text-slate-400"
                >
                  Rule Name
                </label>
                <input
                  id="rule-name"
                  type="text"
                  value={ruleForm.name}
                  onChange={(e) =>
                    setRuleForm((prev) => ({ ...prev, name: e.target.value }))
                  }
                  placeholder="e.g. Rema 1000 Groceries"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="rule-priority"
                  className="mb-1 block text-xs font-medium text-slate-400"
                >
                  Priority
                </label>
                <input
                  id="rule-priority"
                  type="number"
                  value={ruleForm.priority}
                  onChange={(e) =>
                    setRuleForm((prev) => ({
                      ...prev,
                      priority: e.target.value,
                    }))
                  }
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="rule-target-kind"
                  className="mb-1 block text-xs font-medium text-slate-400"
                >
                  Target Kind (Optional)
                </label>
                <select
                  id="rule-target-kind"
                  value={ruleForm.targetKind}
                  onChange={(e) =>
                    setRuleForm((prev) => ({
                      ...prev,
                      targetKind: e.target.value,
                    }))
                  }
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
                >
                  {TARGET_KINDS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <label
                  htmlFor="rule-target-category"
                  className="mb-1 block text-xs font-medium text-slate-400"
                >
                  Target Category
                </label>
                <select
                  id="rule-target-category"
                  value={ruleForm.targetCategoryId}
                  onChange={(e) =>
                    setRuleForm((prev) => ({
                      ...prev,
                      targetCategoryId: e.target.value,
                    }))
                  }
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
                >
                  <option value="">No category change</option>
                  {ruleCategoryOptions.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="rule-merchant-exact"
                  className="mb-1 block text-xs font-medium text-slate-400"
                >
                  Merchant Exact
                </label>
                <input
                  id="rule-merchant-exact"
                  type="text"
                  value={ruleForm.merchantExact}
                  onChange={(e) =>
                    setRuleForm((prev) => ({
                      ...prev,
                      merchantExact: e.target.value,
                    }))
                  }
                  placeholder="REMA 1000"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="rule-merchant-contains"
                  className="mb-1 block text-xs font-medium text-slate-400"
                >
                  Merchant Contains
                </label>
                <input
                  id="rule-merchant-contains"
                  type="text"
                  value={ruleForm.merchantContains}
                  onChange={(e) =>
                    setRuleForm((prev) => ({
                      ...prev,
                      merchantContains: e.target.value,
                    }))
                  }
                  placeholder="REMA"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="rule-iban"
                  className="mb-1 block text-xs font-medium text-slate-400"
                >
                  Counterparty IBAN
                </label>
                <input
                  id="rule-iban"
                  type="text"
                  value={ruleForm.counterpartyIban}
                  onChange={(e) =>
                    setRuleForm((prev) => ({
                      ...prev,
                      counterpartyIban: e.target.value,
                    }))
                  }
                  placeholder="NO93..."
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="rule-remittance-contains"
                  className="mb-1 block text-xs font-medium text-slate-400"
                >
                  Remittance Contains
                </label>
                <input
                  id="rule-remittance-contains"
                  type="text"
                  value={ruleForm.remittanceContains}
                  onChange={(e) =>
                    setRuleForm((prev) => ({
                      ...prev,
                      remittanceContains: e.target.value,
                    }))
                  }
                  placeholder="Husleie"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="rule-remittance-regex"
                  className="mb-1 block text-xs font-medium text-slate-400"
                >
                  Remittance Regex
                </label>
                <input
                  id="rule-remittance-regex"
                  type="text"
                  value={ruleForm.remittanceRegex}
                  onChange={(e) =>
                    setRuleForm((prev) => ({
                      ...prev,
                      remittanceRegex: e.target.value,
                    }))
                  }
                  placeholder="^RUTER\\b"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="rule-mcc"
                  className="mb-1 block text-xs font-medium text-slate-400"
                >
                  MCC
                </label>
                <input
                  id="rule-mcc"
                  type="text"
                  value={ruleForm.mcc}
                  onChange={(e) =>
                    setRuleForm((prev) => ({ ...prev, mcc: e.target.value }))
                  }
                  placeholder="5411"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="rule-direction"
                  className="mb-1 block text-xs font-medium text-slate-400"
                >
                  Direction
                </label>
                <select
                  id="rule-direction"
                  value={ruleForm.direction}
                  onChange={(e) =>
                    setRuleForm((prev) => ({
                      ...prev,
                      direction: e.target.value,
                    }))
                  }
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
                >
                  <option value="">Any direction</option>
                  <option value="debit">Debit (outgoing)</option>
                  <option value="credit">Credit (incoming)</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="rule-account"
                  className="mb-1 block text-xs font-medium text-slate-400"
                >
                  Account
                </label>
                <select
                  id="rule-account"
                  value={ruleForm.accountId}
                  onChange={(e) =>
                    setRuleForm((prev) => ({
                      ...prev,
                      accountId: e.target.value,
                    }))
                  }
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
                >
                  <option value="">Any account</option>
                  {(accountsQuery.data ?? []).map((acct) => (
                    <option key={acct.id} value={acct.id}>
                      {acct.display_name || acct.name} ({acct.currency})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="rule-min-amount"
                  className="mb-1 block text-xs font-medium text-slate-400"
                >
                  Min Amount (NOK)
                </label>
                <input
                  id="rule-min-amount"
                  type="text"
                  inputMode="decimal"
                  value={ruleForm.minAmountMajor}
                  onChange={(e) =>
                    setRuleForm((prev) => ({
                      ...prev,
                      minAmountMajor: e.target.value,
                    }))
                  }
                  placeholder="0.00"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="rule-max-amount"
                  className="mb-1 block text-xs font-medium text-slate-400"
                >
                  Max Amount (NOK)
                </label>
                <input
                  id="rule-max-amount"
                  type="text"
                  inputMode="decimal"
                  value={ruleForm.maxAmountMajor}
                  onChange={(e) =>
                    setRuleForm((prev) => ({
                      ...prev,
                      maxAmountMajor: e.target.value,
                    }))
                  }
                  placeholder="5000.00"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              {!editingRuleId ? (
                <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={ruleForm.applyToExisting}
                    onChange={(e) =>
                      setRuleForm((prev) => ({
                        ...prev,
                        applyToExisting: e.target.checked,
                      }))
                    }
                    className="h-4 w-4 rounded border-slate-700 bg-slate-950 text-emerald-500 focus:ring-emerald-500"
                  />
                  <span>Apply to existing unlocked transactions</span>
                </label>
              ) : (
                <span className="text-xs text-slate-400">
                  Use &ldquo;Re-run Categorization&rdquo; after editing to
                  re-evaluate unlocked transactions.
                </span>
              )}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={closeRuleForm}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isRuleMutating}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
                >
                  {isRuleMutating && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  )}
                  <span>{editingRuleId ? 'Save Rule' : 'Create Rule'}</span>
                </button>
              </div>
            </div>
          </form>
        )}

        {ruleActionError && (
          <div className="mt-4 flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
            <span>{ruleActionError}</span>
          </div>
        )}

        {/* Rules List */}
        <div className="mt-4">
          {rulesQuery.isLoading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
              <span>Loading categorization rules…</span>
            </div>
          ) : rulesQuery.isError ? (
            <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3.5 text-sm text-rose-200">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <span>{getErrorMessage(rulesQuery.error)}</span>
            </div>
          ) : (rulesQuery.data ?? []).length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 px-4 py-10 text-center">
              <Tags className="mx-auto h-7 w-7 text-slate-600" />
              <p className="mt-2 text-sm font-medium text-slate-300">
                No categorization rules yet
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Create a rule above or categorize a transaction to trigger
                one-click rule proposals.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {(rulesQuery.data ?? []).map((rule) => {
                const conditionChips = formatRuleConditionChips(
                  rule.conditions,
                  accountNamesById,
                );
                const isToggling =
                  updateRuleMutation.isPending &&
                  updateRuleMutation.variables?.id === rule.id;
                const isDeleting =
                  deleteRuleMutation.isPending &&
                  deleteRuleMutation.variables === rule.id;

                return (
                  <div
                    key={rule.id}
                    className={`flex flex-col gap-3 rounded-xl border p-4 transition sm:flex-row sm:items-start sm:justify-between ${
                      rule.is_active
                        ? 'border-slate-800 bg-slate-950/60'
                        : 'border-slate-800/60 bg-slate-950/30 opacity-70'
                    }`}
                  >
                    <div className="min-w-0 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slate-300">
                          P{rule.priority}
                        </span>
                        <span className="text-sm font-semibold text-slate-100">
                          {rule.name}
                        </span>
                        {rule.target_category_name && (
                          <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-700/80 bg-slate-900 px-2 py-0.5 text-xs font-medium text-slate-200">
                            <span
                              className="h-2 w-2 rounded-full"
                              style={{
                                backgroundColor:
                                  rule.target_category_color || '#10b981',
                              }}
                            />
                            {rule.target_category_name}
                          </span>
                        )}
                        {rule.target_kind && (
                          <span className="rounded-md border border-sky-500/25 bg-sky-500/10 px-2 py-0.5 text-[11px] font-medium capitalize text-sky-300">
                            {rule.target_kind}
                          </span>
                        )}
                        {rule.is_degraded && (
                          <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-300">
                            <AlertTriangle className="h-3 w-3" />
                            Degraded
                          </span>
                        )}
                      </div>

                      {conditionChips.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {conditionChips.map((chip) => (
                            <span
                              key={chip}
                              className="rounded border border-slate-800 bg-slate-900/90 px-2 py-0.5 font-mono text-[11px] text-slate-300"
                            >
                              {chip}
                            </span>
                          ))}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
                        <span>
                          <strong className="font-mono text-slate-200">
                            {rule.hit_count}
                          </strong>{' '}
                          {rule.hit_count === 1 ? 'hit' : 'hits'}
                        </span>
                        <span>·</span>
                        <span>
                          <strong className="font-mono text-slate-200">
                            {rule.override_count}
                          </strong>{' '}
                          {rule.override_count === 1 ? 'override' : 'overrides'}
                        </span>
                        <span>·</span>
                        <span className="capitalize">Source: {rule.source}</span>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        disabled={isToggling}
                        onClick={() =>
                          updateRuleMutation.mutate({
                            id: rule.id,
                            payload: { is_active: !rule.is_active },
                          })
                        }
                        className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition disabled:opacity-50 ${
                          rule.is_active
                            ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                            : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {rule.is_active ? 'Active' : 'Paused'}
                      </button>

                      <button
                        type="button"
                        onClick={() => openEditRuleForm(rule)}
                        aria-label={`Edit rule ${rule.name}`}
                        className="rounded-lg border border-slate-700/80 bg-slate-900 p-1.5 text-slate-300 transition hover:border-slate-600 hover:bg-slate-800 hover:text-slate-100"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>

                      <button
                        type="button"
                        disabled={isDeleting}
                        onClick={() => deleteRuleMutation.mutate(rule.id)}
                        aria-label={`Delete rule ${rule.name}`}
                        className="rounded-lg border border-slate-700/80 bg-slate-900 p-1.5 text-slate-400 transition hover:border-rose-500/35 hover:bg-rose-500/10 hover:text-rose-300 disabled:opacity-50"
                      >
                        {isDeleting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Categories & Budget Buckets Section */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-100">
              Categories &amp; Budget Buckets
            </h2>
            <p className="text-xs text-slate-400">
              Assign categories to 50/30/20 budget buckets or archive unused
              categories.
            </p>
          </div>

          {buckets.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {buckets.map((bucket) => (
                <span
                  key={bucket.id}
                  className="inline-flex items-center gap-1.5 rounded-full border border-slate-800 bg-slate-950/70 px-2.5 py-1 text-xs text-slate-300"
                >
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: bucket.color }}
                  />
                  <span className="font-medium">{bucket.name}</span>
                  <span className="font-mono text-[11px] text-slate-400">
                    {Math.round(bucket.target_percentage_bps / 100)}%
                  </span>
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Create Category Form */}
        <form
          onSubmit={handleCreateCategory}
          className="mt-4 grid gap-3 rounded-xl border border-slate-800 bg-slate-950/60 p-4 sm:grid-cols-2 lg:grid-cols-5"
        >
          <div className="lg:col-span-2">
            <label
              htmlFor="cat-name"
              className="mb-1 block text-xs font-medium text-slate-400"
            >
              Category Name
            </label>
            <input
              id="cat-name"
              type="text"
              value={catName}
              onChange={(e) => setCatName(e.target.value)}
              placeholder="e.g. Coffee & Snacks"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="cat-kind"
              className="mb-1 block text-xs font-medium text-slate-400"
            >
              Kind
            </label>
            <select
              id="cat-kind"
              value={catKind}
              onChange={(e) => setCatKind(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
            >
              {CATEGORY_KINDS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="cat-bucket"
              className="mb-1 block text-xs font-medium text-slate-400"
            >
              Budget Bucket
            </label>
            <select
              id="cat-bucket"
              value={catBucketId}
              onChange={(e) => setCatBucketId(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
            >
              <option value="">No bucket</option>
              {buckets.map((bucket) => (
                <option key={bucket.id} value={bucket.id}>
                  {bucket.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col justify-between gap-2 sm:col-span-2 lg:col-span-1">
            <div>
              <label
                htmlFor="cat-color"
                className="mb-1 block text-xs font-medium text-slate-400"
              >
                Color
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="cat-color"
                  type="color"
                  value={catColor}
                  onChange={(e) => setCatColor(e.target.value)}
                  className="h-8 w-10 cursor-pointer rounded border border-slate-700 bg-slate-950 p-0.5"
                />
                <div className="flex flex-wrap gap-1">
                  {COLOR_PRESETS.slice(0, 4).map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      aria-label={`Select color ${hex}`}
                      onClick={() => setCatColor(hex)}
                      className={`h-4 w-4 rounded-full border ${
                        catColor.toLowerCase() === hex.toLowerCase()
                          ? 'border-white scale-110'
                          : 'border-slate-700'
                      }`}
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 sm:col-span-2 lg:col-span-5">
            <div>
              {catError && (
                <span className="text-xs text-rose-300">{catError}</span>
              )}
            </div>
            <button
              type="submit"
              disabled={createCategoryMutation.isPending}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
            >
              {createCategoryMutation.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Plus className="h-3.5 w-3.5" />
              )}
              <span>Add Category</span>
            </button>
          </div>
        </form>

        {/* Categories List */}
        <div className="mt-4">
          {categoriesQuery.isLoading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
              <span>Loading categories…</span>
            </div>
          ) : categoriesQuery.isError ? (
            <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3.5 text-sm text-rose-200">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <span>{getErrorMessage(categoriesQuery.error)}</span>
            </div>
          ) : (
            <div className="grid gap-2.5 sm:grid-cols-2">
              {categories.map((cat: CategoryItem) => {
                const bucket = cat.bucket_id
                  ? bucketsById.get(cat.bucket_id)
                  : undefined;
                const isArchiving =
                  updateCategoryMutation.isPending &&
                  updateCategoryMutation.variables?.id === cat.id;
                const isDeleting =
                  deleteCategoryMutation.isPending &&
                  deleteCategoryMutation.variables === cat.id;

                return (
                  <div
                    key={cat.id}
                    className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-3 transition ${
                      cat.is_archived
                        ? 'border-slate-800/60 bg-slate-950/30 opacity-65'
                        : 'border-slate-800 bg-slate-950/60'
                    }`}
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: cat.color || '#64748b' }}
                        />
                        <span className="truncate text-sm font-medium text-slate-100">
                          {cat.name}
                        </span>
                        {cat.is_system && (
                          <span className="rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                            System
                          </span>
                        )}
                        {cat.is_archived && (
                          <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] font-medium text-slate-400">
                            Archived
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                        <span className="capitalize">{cat.kind}</span>
                        {cat.bucket_name && (
                          <>
                            <span>·</span>
                            <span className="inline-flex items-center gap-1 text-slate-300">
                              {bucket && (
                                <span
                                  className="h-1.5 w-1.5 rounded-full"
                                  style={{ backgroundColor: bucket.color }}
                                />
                              )}
                              {cat.bucket_name}
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isArchiving}
                        onClick={() =>
                          updateCategoryMutation.mutate({
                            id: cat.id,
                            payload: { is_archived: !cat.is_archived },
                          })
                        }
                        title={
                          cat.is_archived
                            ? 'Restore category'
                            : 'Archive category'
                        }
                        aria-label={
                          cat.is_archived
                            ? `Restore category ${cat.name}`
                            : `Archive category ${cat.name}`
                        }
                        className="rounded-lg border border-slate-700/80 bg-slate-900 p-1.5 text-slate-300 transition hover:border-slate-600 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50"
                      >
                        {isArchiving ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : cat.is_archived ? (
                          <ArchiveRestore className="h-3.5 w-3.5" />
                        ) : (
                          <Archive className="h-3.5 w-3.5" />
                        )}
                      </button>

                      {!cat.is_system && (
                        <button
                          type="button"
                          disabled={isDeleting}
                          onClick={() => deleteCategoryMutation.mutate(cat.id)}
                          aria-label={`Delete category ${cat.name}`}
                          className="rounded-lg border border-slate-700/80 bg-slate-900 p-1.5 text-slate-400 transition hover:border-rose-500/35 hover:bg-rose-500/10 hover:text-rose-300 disabled:opacity-50"
                        >
                          {isDeleting ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="h-3.5 w-3.5" />
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
