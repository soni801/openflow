import { Check, ChevronDown, Search, Tag } from 'lucide-react';
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { CategoryItem } from '../lib/api';
import { CategoryIcon } from '../lib/categoryIcons';

export interface SelectOption {
  value: string;
  label: string;
  subtitle?: string;
  color?: string | null;
  icon?: ReactNode;
  disabled?: boolean;
}

interface SelectDropdownProps {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  disabled?: boolean;
  compact?: boolean;
  ariaLabel?: string;
  id?: string;
  className?: string;
  stopPropagation?: boolean;
}

export function SelectDropdown({
  value,
  onChange,
  options,
  placeholder = 'Select…',
  searchable = false,
  searchPlaceholder = 'Search…',
  disabled = false,
  compact = false,
  ariaLabel,
  id,
  className = '',
  stopPropagation = false,
}: SelectDropdownProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [highlightedIdx, setHighlightedIdx] = useState(0);
  const [openUpward, setOpenUpward] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) ?? null,
    [options, value],
  );

  const filteredOptions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        (opt.subtitle && opt.subtitle.toLowerCase().includes(q)),
    );
  }, [options, search]);

  useEffect(() => {
    if (!open) return;

    // Check viewport space to flip upward if close to bottom
    if (triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      setOpenUpward(spaceBelow < 260 && rect.top > 260);
    }

    const activeIdx = filteredOptions.findIndex((o) => o.value === value);
    setHighlightedIdx(activeIdx >= 0 ? activeIdx : 0);

    if (searchable) {
      requestAnimationFrame(() => searchInputRef.current?.focus());
    }

    function handleOutsideClick(event: MouseEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
        setSearch('');
      }
    }

    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [open, searchable, value, filteredOptions.length]);

  function selectValue(nextValue: string) {
    onChange(nextValue);
    setOpen(false);
    setSearch('');
  }

  function handleKeyDown(event: ReactKeyboardEvent) {
    if (disabled) return;
    if (!open) {
      if (
        event.key === 'Enter' ||
        event.key === ' ' ||
        event.key === 'ArrowDown'
      ) {
        event.preventDefault();
        setOpen(true);
      }
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
      setSearch('');
      triggerRef.current?.focus();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      setHighlightedIdx((prev) =>
        filteredOptions.length === 0 ? 0 : (prev + 1) % filteredOptions.length,
      );
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlightedIdx((prev) =>
        filteredOptions.length === 0
          ? 0
          : (prev - 1 + filteredOptions.length) % filteredOptions.length,
      );
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const opt = filteredOptions[highlightedIdx];
      if (opt && !opt.disabled) {
        selectValue(opt.value);
      }
    }
  }

  return (
    <div
      ref={containerRef}
      className={`relative ${className}`}
      onClick={stopPropagation ? (e) => e.stopPropagation() : undefined}
    >
      <button
        ref={triggerRef}
        id={id}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="listbox"
        onClick={(e) => {
          if (stopPropagation) e.stopPropagation();
          if (!disabled) setOpen((prev) => !prev);
        }}
        onKeyDown={handleKeyDown}
        className={`flex w-full items-center justify-between gap-2 rounded-lg border border-slate-700/80 bg-slate-950 text-left text-slate-100 transition hover:border-slate-600 focus:border-emerald-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60 ${
          compact ? 'px-2.5 py-1.5 text-xs' : 'px-3 py-2 text-sm'
        }`}
      >
        <span className="flex min-w-0 items-center gap-2">
          {selectedOption?.icon && (
            <span className="shrink-0">{selectedOption.icon}</span>
          )}
          <span
            className={`truncate ${
              selectedOption ? 'text-slate-100' : 'text-slate-400'
            }`}
          >
            {selectedOption ? selectedOption.label : placeholder}
          </span>
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <div
          role="listbox"
          onKeyDown={handleKeyDown}
          className={`animate-dropdown-enter absolute left-0 z-50 w-full min-w-52 overflow-hidden rounded-xl border border-slate-700/90 bg-slate-900 shadow-2xl ${
            openUpward ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
          }`}
        >
          {searchable && (
            <div className="border-b border-slate-800 p-2">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setHighlightedIdx(0);
                  }}
                  placeholder={searchPlaceholder}
                  className="w-full rounded-md border border-slate-700/80 bg-slate-950 py-1.5 pr-2.5 pl-8 text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                />
              </div>
            </div>
          )}

          <div className="max-h-64 overflow-y-auto p-1">
            {filteredOptions.length === 0 ? (
              <div className="px-3 py-4 text-center text-xs text-slate-500">
                No matching options
              </div>
            ) : (
              filteredOptions.map((opt, idx) => {
                const isSelected = opt.value === value;
                const isHighlighted = idx === highlightedIdx;
                return (
                  <button
                    key={opt.value || '__empty__'}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    disabled={opt.disabled}
                    onMouseEnter={() => setHighlightedIdx(idx)}
                    onClick={() => {
                      if (!opt.disabled) selectValue(opt.value);
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition ${
                      isSelected
                        ? 'bg-emerald-500/15 text-emerald-200'
                        : isHighlighted
                          ? 'bg-slate-800 text-slate-100'
                          : 'text-slate-300 hover:bg-slate-800/70'
                    } ${opt.disabled ? 'cursor-not-allowed opacity-50' : ''}`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      {opt.icon && <span className="shrink-0">{opt.icon}</span>}
                      <span className="min-w-0">
                        <span className="block truncate font-medium">
                          {opt.label}
                        </span>
                        {opt.subtitle && (
                          <span className="block truncate text-[10px] text-slate-400">
                            {opt.subtitle}
                          </span>
                        )}
                      </span>
                    </span>
                    {isSelected && (
                      <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

interface CategorySelectProps {
  categories: CategoryItem[];
  value: string;
  onChange: (value: string) => void;
  emptyLabel?: string;
  disabled?: boolean;
  compact?: boolean;
  ariaLabel?: string;
  id?: string;
  className?: string;
  stopPropagation?: boolean;
}

export function CategorySelect({
  categories,
  value,
  onChange,
  emptyLabel = 'Uncategorized',
  disabled = false,
  compact = false,
  ariaLabel = 'Select category',
  id,
  className = '',
  stopPropagation = false,
}: CategorySelectProps) {
  const options = useMemo<SelectOption[]>(() => {
    const emptyOpt: SelectOption = {
      value: '',
      label: emptyLabel,
      icon: <Tag className="h-3.5 w-3.5 text-slate-500" />,
    };
    const catOpts: SelectOption[] = categories.map((cat) => ({
      value: cat.id,
      label: cat.name,
      subtitle: cat.bucket_name ?? cat.kind,
      color: cat.color,
      icon: (
        <CategoryIcon
          icon={cat.icon}
          name={cat.name}
          kind={cat.kind}
          color={cat.color || '#94a3b8'}
          className="h-3.5 w-3.5"
        />
      ),
    }));
    return [emptyOpt, ...catOpts];
  }, [categories, emptyLabel]);

  return (
    <SelectDropdown
      id={id}
      value={value}
      onChange={onChange}
      options={options}
      placeholder={emptyLabel}
      searchable={categories.length > 6}
      searchPlaceholder="Search categories…"
      disabled={disabled}
      compact={compact}
      ariaLabel={ariaLabel}
      className={className}
      stopPropagation={stopPropagation}
    />
  );
}
