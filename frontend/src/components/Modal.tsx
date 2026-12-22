import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react';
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
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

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
  const panelRef = useRef<HTMLDivElement>(null);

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
      // A control inside the dialog, such as an open dropdown, may already have used the key
      if (event.key === 'Escape' && !event.defaultPrevented) {
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, closeDisabled, onClose]);

  // Move focus into the dialog, and back to where it was when the dialog closes
  useEffect(() => {
    const panel = panelRef.current;
    if (!open || !panel) return;
    const previouslyFocused = document.activeElement;
    if (!panel.contains(previouslyFocused)) {
      panel.focus();
    }
    return () => {
      if (previouslyFocused instanceof HTMLElement) {
        previouslyFocused.focus();
      }
    };
  }, [open, rendered]);

  function keepFocusInside(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Tab') return;
    const focusable = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
    ).filter((element) => element.offsetParent !== null);
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first || !last) {
      event.preventDefault();
      return;
    }

    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === event.currentTarget)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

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
        ref={panelRef}
        role="dialog"
        tabIndex={-1}
        onKeyDown={keepFocusInside}
        aria-modal="true"
        aria-labelledby={labelledBy}
        onClick={(e) => e.stopPropagation()}
        className={`focus:outline-none ${isClosing ? 'animate-modal-exit' : 'animate-modal-enter'} ${panelClassName}`.trim()}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
