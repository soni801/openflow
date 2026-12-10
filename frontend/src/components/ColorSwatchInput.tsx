export interface ColorSwatchInputProps {
  id?: string;
  value: string;
  onChange: (hex: string) => void;
  ariaLabel: string;
  disabled?: boolean;
  className?: string;
}

/**
 * Clean, rounded color swatch button wrapping a visually hidden native color
 * picker so browsers never render a rectangular outline box around the swatch.
 */
export function ColorSwatchInput({
  id,
  value,
  onChange,
  ariaLabel,
  disabled = false,
  className = '',
}: ColorSwatchInputProps) {
  return (
    <label
      htmlFor={id}
      className={`relative inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-slate-600/80 shadow-inner transition hover:scale-105 hover:border-slate-400 focus-within:border-emerald-400 focus-within:ring-2 focus-within:ring-emerald-500/40 ${
        disabled ? 'pointer-events-none opacity-50' : ''
      } ${className}`}
      style={{ backgroundColor: value }}
      title={ariaLabel}
    >
      <input
        id={id}
        type="color"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={ariaLabel}
        disabled={disabled}
        className="sr-only"
      />
    </label>
  );
}
