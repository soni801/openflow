import { useState } from 'react';

interface UserAvatarProps {
  name: string;
  avatarUrl?: string | null;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<UserAvatarProps['size']>, string> = {
  xs: 'h-6 w-6 text-[10px]',
  sm: 'h-7 w-7 text-xs',
  md: 'h-9 w-9 text-xs',
  lg: 'h-12 w-12 text-sm',
  xl: 'h-16 w-16 text-lg',
};

const BG_PALETTE = [
  'bg-emerald-500/20 text-emerald-300 border-emerald-500/35',
  'bg-sky-500/20 text-sky-300 border-sky-500/35',
  'bg-violet-500/20 text-violet-300 border-violet-500/35',
  'bg-amber-500/20 text-amber-300 border-amber-500/35',
  'bg-teal-500/20 text-teal-300 border-teal-500/35',
  'bg-rose-500/20 text-rose-300 border-rose-500/35',
];

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function getPaletteClass(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  return BG_PALETTE[Math.abs(hash) % BG_PALETTE.length];
}

export function UserAvatar({
  name,
  avatarUrl,
  size = 'md',
  className = '',
}: UserAvatarProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const showImage = Boolean(avatarUrl && failedUrl !== avatarUrl);
  const sizeCls = SIZE_CLASSES[size];

  if (showImage && avatarUrl) {
    return (
      <img
        src={avatarUrl}
        alt={name}
        onError={() => setFailedUrl(avatarUrl)}
        className={`shrink-0 rounded-full border border-slate-700/80 object-cover bg-slate-900 ${sizeCls} ${className}`}
      />
    );
  }

  return (
    <span
      aria-label={name}
      className={`inline-flex shrink-0 items-center justify-center rounded-full border font-semibold select-none ${sizeCls} ${getPaletteClass(
        name,
      )} ${className}`}
    >
      {getInitials(name)}
    </span>
  );
}
