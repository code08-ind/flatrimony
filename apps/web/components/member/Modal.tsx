'use client';

import { useEffect, useRef, type ReactNode } from 'react';

/** A modal dialog (focus stays inside; Escape closes) open while `open` is true. */
export function Modal({
  open,
  onClose,
  labelledBy,
  label,
  testId,
  children,
}: {
  open: boolean;
  onClose: () => void;
  /** The id of the dialog's title, or `label` when it has none. */
  labelledBy?: string;
  label?: string;
  testId: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className="dialog dialog-center"
      aria-labelledby={labelledBy}
      aria-label={labelledBy ? undefined : label}
      data-testid={open ? testId : undefined}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      {open ? children : null}
    </dialog>
  );
}
