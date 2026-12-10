import { CheckCircle2, Circle } from 'lucide-react';
import type { PasswordPolicy } from '../lib/api';

export const DEFAULT_PASSWORD_POLICY: PasswordPolicy = {
  min_length: 12,
  max_length: 128,
  require_uppercase: false,
  require_lowercase: false,
  require_digit: false,
  require_special: false,
};

export interface PasswordCheckItem {
  id: string;
  label: string;
  met: boolean;
}

export interface PasswordEvaluation {
  valid: boolean;
  checks: PasswordCheckItem[];
  strengthLabel: 'Too short' | 'Weak' | 'Fair' | 'Good' | 'Strong';
  strengthLevel: 0 | 1 | 2 | 3 | 4;
  error: string | null;
}

export function evaluatePassword(
  password: string,
  policy: PasswordPolicy = DEFAULT_PASSWORD_POLICY,
  confirmPassword?: string,
): PasswordEvaluation {
  const minLen = policy.min_length || DEFAULT_PASSWORD_POLICY.min_length;
  const maxLen = policy.max_length || DEFAULT_PASSWORD_POLICY.max_length;

  const hasLength = password.length >= minLen && password.length <= maxLen;
  const hasUpper = /[A-Z]/.test(password);
  const hasLower = /[a-z]/.test(password);
  const hasDigit = /\d/.test(password);
  const hasSpecial = /[^A-Za-z0-9]/.test(password);

  const checks: PasswordCheckItem[] = [
    {
      id: 'length',
      label:
        password.length > maxLen
          ? `Maximum ${maxLen} characters (${password.length}/${maxLen})`
          : `At least ${minLen} characters (${password.length}/${minLen})`,
      met: hasLength,
    },
  ];

  if (policy.require_uppercase) {
    checks.push({
      id: 'upper',
      label: 'Uppercase letter (A–Z)',
      met: hasUpper,
    });
  }
  if (policy.require_lowercase) {
    checks.push({
      id: 'lower',
      label: 'Lowercase letter (a–z)',
      met: hasLower,
    });
  }
  if (policy.require_digit) {
    checks.push({
      id: 'digit',
      label: 'Number (0–9)',
      met: hasDigit,
    });
  }
  if (policy.require_special) {
    checks.push({
      id: 'special',
      label: 'Special character (!@#$…)',
      met: hasSpecial,
    });
  }
  if (confirmPassword !== undefined) {
    checks.push({
      id: 'match',
      label: 'Passwords match',
      met: password.length > 0 && password === confirmPassword,
    });
  }

  let strengthLevel: 0 | 1 | 2 | 3 | 4 = 0;
  let strengthLabel: PasswordEvaluation['strengthLabel'] = 'Too short';
  if (password.length > 0) {
    const classCount = [hasUpper, hasLower, hasDigit, hasSpecial].filter(
      Boolean,
    ).length;
    if (password.length < minLen) {
      strengthLevel = 1;
      strengthLabel = 'Too short';
    } else if (classCount <= 1 && password.length < minLen + 4) {
      strengthLevel = 1;
      strengthLabel = 'Weak';
    } else if (classCount <= 2 && password.length < minLen + 4) {
      strengthLevel = 2;
      strengthLabel = 'Fair';
    } else if (password.length >= 16 || classCount >= 3) {
      strengthLevel = 4;
      strengthLabel = 'Strong';
    } else {
      strengthLevel = 3;
      strengthLabel = 'Good';
    }
  }

  const unmet = checks.filter((c) => c.id !== 'match' && !c.met);
  let error: string | null = null;
  if (password.length > maxLen) {
    error = `Password cannot exceed ${maxLen} characters.`;
  } else if (unmet.length > 0) {
    error = `Password does not meet all requirements (${unmet.map((u) => u.label).join(', ')}).`;
  }

  return {
    valid: unmet.length === 0,
    checks,
    strengthLabel,
    strengthLevel,
    error,
  };
}

const STRENGTH_BAR_COLORS: Record<0 | 1 | 2 | 3 | 4, string> = {
  0: 'bg-slate-800',
  1: 'bg-rose-500',
  2: 'bg-amber-500',
  3: 'bg-sky-400',
  4: 'bg-emerald-400',
};

const STRENGTH_TEXT_COLORS: Record<0 | 1 | 2 | 3 | 4, string> = {
  0: 'text-slate-500',
  1: 'text-rose-300',
  2: 'text-amber-300',
  3: 'text-sky-300',
  4: 'text-emerald-300',
};

export function PasswordRequirements({
  password,
  confirmPassword,
  policy,
}: {
  password: string;
  confirmPassword?: string;
  policy?: PasswordPolicy;
}) {
  const evaluation = evaluatePassword(password, policy, confirmPassword);
  const showActive = password.length > 0 || (confirmPassword?.length ?? 0) > 0;

  return (
    <div className="rounded-lg border border-slate-800/80 bg-slate-950/60 p-3 text-xs">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="font-medium text-slate-400">Password strength</span>
        <span
          className={`font-medium transition-colors ${
            showActive
              ? STRENGTH_TEXT_COLORS[evaluation.strengthLevel]
              : 'text-slate-500'
          }`}
        >
          {showActive ? evaluation.strengthLabel : 'Enter a password'}
        </span>
      </div>

      <div className="mb-2.5 grid grid-cols-4 gap-1.5">
        {[1, 2, 3, 4].map((segment) => {
          const active = showActive && evaluation.strengthLevel >= segment;
          return (
            <div
              key={segment}
              className={`h-1.5 rounded-full transition-colors duration-200 ${
                active
                  ? STRENGTH_BAR_COLORS[evaluation.strengthLevel]
                  : 'bg-slate-800'
              }`}
            />
          );
        })}
      </div>

      <ul className="space-y-1">
        {evaluation.checks.map((check) => (
          <li
            key={check.id}
            className={`flex items-center gap-1.5 transition-colors ${
              check.met ? 'text-emerald-300' : 'text-slate-400'
            }`}
          >
            {check.met ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            ) : (
              <Circle className="h-3.5 w-3.5 shrink-0 text-slate-600" />
            )}
            <span>{check.label}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
