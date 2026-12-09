import type { ReactNode } from 'react';

export interface CollapsibleProps {
  open: boolean;
  className?: string;
  children: ReactNode;
}

export function Collapsible({
  open,
  className = '',
  children,
}: CollapsibleProps) {
  return (
    <div
      className={`collapsible-grid ${className}`.trim()}
      data-open={open ? 'true' : 'false'}
      aria-hidden={!open}
    >
      <div className="collapsible-inner">{children}</div>
    </div>
  );
}
