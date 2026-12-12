/**
 * Whether the member lives in an active stay (v1.1): the Ghar tab shows only then (docs/06 §5.1).
 * A small shared store: the tabs read it, and screens that change a stay refresh it.
 */
import { useEffect, useState } from 'react';
import type { Stay } from '@flatrimony/shared';
import { fetchCurrentStay } from './api';

let current: Stay | null = null;
const listeners = new Set<(s: Stay | null) => void>();

/** Reads the member's stay again and tells every screen using it. */
export async function refreshStay(): Promise<Stay | null> {
  const res = await fetchCurrentStay();
  if (res.ok) {
    current = res.data;
    for (const l of listeners) l(current);
  }
  return current;
}

/** The member's current stay (pending or active), kept fresh by `refreshStay`. */
export function useCurrentStay(): Stay | null {
  const [stay, setStay] = useState<Stay | null>(current);
  useEffect(() => {
    listeners.add(setStay);
    void refreshStay();
    return () => {
      listeners.delete(setStay);
    };
  }, []);
  return stay;
}
