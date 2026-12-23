import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Check, Copy, Landmark, Loader2 } from 'lucide-react';
import { type ChangeEvent, type FormEvent, useState } from 'react';
import { type BankIntegrationStatus, api } from '../lib/api';
import { getErrorMessage } from '../lib/format';

const UUID_PATTERN =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const SECONDARY_BUTTON =
  'inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-700 disabled:opacity-50';

function CallbackUrl({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="flex items-center gap-2">
      <code className="min-w-0 flex-1 overflow-x-auto rounded border border-slate-800 bg-slate-950 px-3 py-1.5 font-mono text-xs text-slate-200">
        {url}
      </code>
      <button
        type="button"
        onClick={() => void handleCopy()}
        className={SECONDARY_BUTTON}
      >
        {copied ? (
          <Check className="h-3.5 w-3.5 text-emerald-400" />
        ) : (
          <Copy className="h-3.5 w-3.5" />
        )}
        <span>{copied ? 'Copied' : 'Copy'}</span>
      </button>
    </div>
  );
}

function AppForm({
  status,
  onSaved,
  onCancel,
}: {
  status: BankIntegrationStatus;
  onSaved: () => void;
  onCancel?: () => void;
}) {
  const [appId, setAppId] = useState(status.enable_banking_app_id ?? '');
  const [privateKey, setPrivateKey] = useState('');

  const saveMutation = useMutation({
    mutationFn: api.saveEnableBankingApp,
    onSuccess: onSaved,
  });

  const trimmedAppId = appId.trim();
  const changesApp =
    status.configured &&
    trimmedAppId.toLowerCase() !== status.enable_banking_app_id?.toLowerCase();

  async function handleFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    setPrivateKey(file ? await file.text() : '');
    // Enable Banking names the downloaded key after the application
    const idFromName = file?.name.match(UUID_PATTERN)?.[0];
    if (idFromName) setAppId(idFromName);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    saveMutation.mutate({ app_id: trimmedAppId, private_key: privateKey });
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="space-y-1.5">
        <div className="text-xs font-medium text-slate-300">
          1. Create an application at{' '}
          <a
            href="https://enablebanking.com/cp/applications"
            target="_blank"
            rel="noreferrer"
            className="text-emerald-300 underline decoration-emerald-500/40 underline-offset-2 hover:text-emerald-200"
          >
            Enable Banking
          </a>{' '}
          with this redirect URL, and link your own bank accounts to it
        </div>
        <CallbackUrl url={status.callback_url} />
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor="enable-banking-key"
          className="block text-xs font-medium text-slate-300"
        >
          2. Choose the private key file (.pem)
        </label>
        <input
          id="enable-banking-key"
          type="file"
          accept=".pem,.key"
          onChange={(e) => void handleFile(e)}
          className="block w-full text-xs text-slate-300 file:mr-3 file:rounded-lg file:border file:border-solid file:border-slate-700 file:bg-slate-800 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-slate-200"
        />
        <p className="text-[11px] text-slate-500">
          The key is stored encrypted and is never shown again.
        </p>
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor="enable-banking-app-id"
          className="block text-xs font-medium text-slate-300"
        >
          3. Application ID
        </label>
        <input
          id="enable-banking-app-id"
          type="text"
          value={appId}
          onChange={(e) => setAppId(e.target.value)}
          placeholder="aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
          autoComplete="off"
          spellCheck={false}
          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 placeholder-slate-600 focus:border-emerald-500 focus:outline-none"
        />
      </div>

      {changesApp && (
        <p className="text-xs text-amber-300">
          Banks connected with your current application must be reconnected.
        </p>
      )}
      {saveMutation.isError && (
        <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-200">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
          <span>{getErrorMessage(saveMutation.error)}</span>
        </div>
      )}

      <div className="flex justify-end gap-2">
        {onCancel && (
          <button type="button" onClick={onCancel} className={SECONDARY_BUTTON}>
            Cancel
          </button>
        )}
        <button
          type="submit"
          disabled={
            !UUID_PATTERN.test(trimmedAppId) ||
            !privateKey ||
            saveMutation.isPending
          }
          className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {saveMutation.isPending && (
            <Loader2 className="h-4 w-4 animate-spin" />
          )}
          <span>Save Application</span>
        </button>
      </div>
    </form>
  );
}

/** Lets the workspace owner add, replace or remove their own Enable Banking application. */
export function EnableBankingAppCard({
  status,
}: {
  status: BankIntegrationStatus;
}) {
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<'view' | 'edit' | 'remove'>('view');

  function handleChanged() {
    setMode('view');
    for (const queryKey of [['bank-status'], ['bank-connections'], ['aspsps']]) {
      void queryClient.invalidateQueries({ queryKey });
    }
  }

  const removeMutation = useMutation({
    mutationFn: api.removeEnableBankingApp,
    onSuccess: handleChanged,
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
            <Landmark className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Your Enable Banking Application
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              {status.configured
                ? `${status.sandbox ? 'Sandbox' : 'Production'} · Auto-sync every ${status.sync_interval_hours}h · Consent window ${status.consent_valid_days} days`
                : 'Each user connects banks with their own application.'}
            </p>
          </div>
        </div>
        {status.configured && mode === 'view' && (
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setMode('edit')}
              className={SECONDARY_BUTTON}
            >
              Change
            </button>
            <button
              type="button"
              onClick={() => setMode('remove')}
              className={SECONDARY_BUTTON}
            >
              Remove
            </button>
          </div>
        )}
      </div>

      {(!status.configured || mode === 'edit') && (
        <AppForm
          status={status}
          onSaved={handleChanged}
          onCancel={status.configured ? () => setMode('view') : undefined}
        />
      )}

      {status.configured && mode === 'remove' && (
        <div className="space-y-3 rounded-lg border border-rose-500/30 bg-rose-500/5 p-3.5 text-xs text-slate-300">
          <p>
            Your Enable Banking connections stop syncing and must be
            reconnected. Accounts and transactions are kept. To withdraw your
            consent and delete transactions, disconnect the bank itself.
          </p>
          {removeMutation.isError && (
            <p className="text-rose-300">
              {getErrorMessage(removeMutation.error)}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setMode('view')}
              className={SECONDARY_BUTTON}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => removeMutation.mutate()}
              disabled={removeMutation.isPending}
              className="rounded-lg bg-rose-500 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-rose-400 disabled:opacity-50"
            >
              Remove Application
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
