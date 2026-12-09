import { type ReactNode, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  closeDisabled?: boolean;
  labelledBy?: string;
  alignBottomOnMobile?: boolean;
  backdropClassName?: string;
  panelClassName?: string;
  children: ReactNode;
}

const EXIT_DURATION_MS = 200;

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function Modal({
  open,
  onClose,
  closeDisabled = false,
  labelledBy,
  alignBottomOnMobile = true,
  backdropClassName = '',
  panelClassName = '',
  children,
}: ModalProps) {
  const [rendered, setRendered] = useState(open);
  const [isClosing, setIsClosing] = useState(false);

  useEffect(() => {
    if (open) {
      setRendered(true);
      setIsClosing(false);
      return;
    }

    if (!rendered) return;

    if (prefersReducedMotion()) {
      setRendered(false);
      setIsClosing(false);
      return;
    }

    setIsClosing(true);
    const timer = window.setTimeout(() => {
      setRendered(false);
      setIsClosing(false);
    }, EXIT_DURATION_MS);

    return () => window.clearTimeout(timer);
  }, [open, rendered]);

  useEffect(() => {
    if (!open || closeDisabled) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, closeDisabled, onClose]);

  if (!rendered || typeof document === 'undefined') {
    return null;
  }

  const alignmentClasses = alignBottomOnMobile
    ? 'items-end justify-center p-0 sm:items-center sm:p-4'
    : 'items-center justify-center p-4';

  return createPortal(
    <div
      className={`fixed inset-0 z-50 flex bg-slate-950/80 backdrop-blur-sm ${alignmentClasses} ${
        isClosing ? 'animate-fade-out pointer-events-none' : 'animate-fade-in'
      } ${backdropClassName}`.trim()}
      onClick={(e) => {
        if (e.target === e.currentTarget && !closeDisabled) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        onClick={(e) => e.stopPropagation()}
        className={`${isClosing ? 'animate-modal-exit' : 'animate-modal-enter'} ${panelClassName}`.trim()}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
