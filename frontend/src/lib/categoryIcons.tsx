import {
  ArrowLeftRight,
  Briefcase,
  Car,
  Coffee,
  CreditCard,
  Dumbbell,
  Gamepad2,
  Gift,
  GraduationCap,
  HeartPulse,
  Home,
  Landmark,
  type LucideIcon,
  Music,
  Phone,
  PiggyBank,
  Plane,
  Repeat,
  Shield,
  ShoppingBag,
  ShoppingCart,
  Sparkles,
  Tag,
  Train,
  TrendingUp,
  Tv,
  Utensils,
  Wifi,
  Zap,
} from 'lucide-react';

export interface CategoryIconOption {
  key: string;
  label: string;
  icon: LucideIcon;
}

export const CATEGORY_ICON_OPTIONS: CategoryIconOption[] = [
  { key: 'tag', label: 'Tag', icon: Tag },
  { key: 'shopping-cart', label: 'Groceries', icon: ShoppingCart },
  { key: 'utensils', label: 'Dining', icon: Utensils },
  { key: 'coffee', label: 'Coffee', icon: Coffee },
  { key: 'home', label: 'Housing', icon: Home },
  { key: 'zap', label: 'Utilities', icon: Zap },
  { key: 'wifi', label: 'Internet', icon: Wifi },
  { key: 'phone', label: 'Phone', icon: Phone },
  { key: 'car', label: 'Car & Fuel', icon: Car },
  { key: 'train', label: 'Transit', icon: Train },
  { key: 'plane', label: 'Travel', icon: Plane },
  { key: 'shopping-bag', label: 'Shopping', icon: ShoppingBag },
  { key: 'tv', label: 'Streaming', icon: Tv },
  { key: 'music', label: 'Music', icon: Music },
  { key: 'gamepad-2', label: 'Gaming', icon: Gamepad2 },
  { key: 'heart-pulse', label: 'Health', icon: HeartPulse },
  { key: 'dumbbell', label: 'Fitness', icon: Dumbbell },
  { key: 'graduation-cap', label: 'Education', icon: GraduationCap },
  { key: 'shield', label: 'Insurance', icon: Shield },
  { key: 'piggy-bank', label: 'Savings', icon: PiggyBank },
  { key: 'trending-up', label: 'Investments', icon: TrendingUp },
  { key: 'briefcase', label: 'Salary', icon: Briefcase },
  { key: 'landmark', label: 'Banking', icon: Landmark },
  { key: 'credit-card', label: 'Card & Fees', icon: CreditCard },
  { key: 'repeat', label: 'Subscriptions', icon: Repeat },
  { key: 'arrow-left-right', label: 'Transfer', icon: ArrowLeftRight },
  { key: 'gift', label: 'Gifts', icon: Gift },
  { key: 'sparkles', label: 'Other', icon: Sparkles },
];

const ICON_MAP = new Map<string, LucideIcon>(
  CATEGORY_ICON_OPTIONS.map((opt) => [opt.key, opt.icon]),
);

export function inferCategoryIconKey(name: string, kind?: string): string {
  const n = name.trim().toLowerCase();
  if (kind === 'transfer' || n.includes('transfer')) return 'arrow-left-right';
  if (
    kind === 'income' ||
    n.includes('salary') ||
    n.includes('lønn') ||
    n.includes('income') ||
    n.includes('payroll')
  ) {
    return 'briefcase';
  }
  if (
    n.includes('grocer') ||
    n.includes('daglig') ||
    n.includes('mat') ||
    n.includes('supermarket')
  ) {
    return 'shopping-cart';
  }
  if (n.includes('coffee') || n.includes('cafe') || n.includes('kaffe')) {
    return 'coffee';
  }
  if (
    n.includes('dining') ||
    n.includes('restaurant') ||
    n.includes('food') ||
    n.includes('takeaway')
  ) {
    return 'utensils';
  }
  if (
    n.includes('rent') ||
    n.includes('housing') ||
    n.includes('bolig') ||
    n.includes('husleie') ||
    n.includes('mortgage')
  ) {
    return 'home';
  }
  if (
    n.includes('utilit') ||
    n.includes('strøm') ||
    n.includes('electric') ||
    n.includes('power') ||
    n.includes('energy')
  ) {
    return 'zap';
  }
  if (n.includes('internet') || n.includes('wifi') || n.includes('fiber')) {
    return 'wifi';
  }
  if (n.includes('phone') || n.includes('mobil') || n.includes('telecom')) {
    return 'phone';
  }
  if (
    n.includes('sub') ||
    n.includes('stream') ||
    n.includes('netflix') ||
    n.includes('tv')
  ) {
    return 'tv';
  }
  if (n.includes('music') || n.includes('spotify')) return 'music';
  if (n.includes('game') || n.includes('gaming')) return 'gamepad-2';
  if (
    n.includes('transit') ||
    n.includes('train') ||
    n.includes('tog') ||
    n.includes('kollektiv') ||
    n.includes('ruter')
  ) {
    return 'train';
  }
  if (
    n.includes('transport') ||
    n.includes('car') ||
    n.includes('bil') ||
    n.includes('fuel') ||
    n.includes('bensin')
  ) {
    return 'car';
  }
  if (
    n.includes('travel') ||
    n.includes('flight') ||
    n.includes('reise') ||
    n.includes('hotel')
  ) {
    return 'plane';
  }
  if (n.includes('shop') || n.includes('cloth') || n.includes('klær')) {
    return 'shopping-bag';
  }
  if (
    n.includes('health') ||
    n.includes('helse') ||
    n.includes('pharmacy') ||
    n.includes('apotek') ||
    n.includes('doctor')
  ) {
    return 'heart-pulse';
  }
  if (n.includes('gym') || n.includes('fitness') || n.includes('trening')) {
    return 'dumbbell';
  }
  if (n.includes('insur') || n.includes('forsikring')) return 'shield';
  if (
    n.includes('saving') ||
    n.includes('spare') ||
    n.includes('buffer') ||
    n.includes('emergency')
  ) {
    return 'piggy-bank';
  }
  if (n.includes('invest') || n.includes('fond') || n.includes('stock')) {
    return 'trending-up';
  }
  if (n.includes('gift') || n.includes('gave')) return 'gift';
  if (n.includes('edu') || n.includes('school') || n.includes('skole')) {
    return 'graduation-cap';
  }
  if (n.includes('fee') || n.includes('card') || n.includes('gebyr')) {
    return 'credit-card';
  }
  return 'tag';
}

interface CategoryIconProps {
  icon?: string | null;
  name?: string;
  kind?: string;
  color?: string | null;
  className?: string;
}

export function CategoryIcon({
  icon,
  name = '',
  kind,
  color,
  className = 'h-3.5 w-3.5',
}: CategoryIconProps) {
  const key = icon && ICON_MAP.has(icon) ? icon : inferCategoryIconKey(name, kind);
  const Icon = ICON_MAP.get(key) ?? Tag;
  return (
    <Icon
      className={`shrink-0 ${className}`}
      style={color ? { color } : undefined}
      aria-hidden="true"
    />
  );
}
