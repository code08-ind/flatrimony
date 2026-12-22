/**
 * Whether the member lives in an active stay (v1.1): the Ghar tab shows only then (docs/06 §5.1).
 * A small shared store: the tabs read it, and screens that change a stay refresh it.
 */
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import type { Stay } from '@flatrimony/shared';
import { fetchCurrentStay } from './api';

let current: Stay | null = null;
/** The last read got no answer: it is tried again, so the Ghar tab does not stay away. */
let failed = false;
const listeners = new Set<(s: Stay | null) => void>();

let generation = 0;
/** Nobody signed in has no home to ask for. */
let signedIn = false;
/**
 * Another person signs in on this phone, or nobody: nothing of the last member's home remains, and
 * the new member's is read.
 */
export function resetStay(forMember: boolean) {
  generation += 1;
  signedIn = forMember;
  current = null;
  failed = false;
  for (const l of listeners) l(null);
  if (forMember) void refreshStay();
}

/** Reads the member's stay again and tells every screen using it. */
export async function refreshStay(): Promise<Stay | null> {
  if (!signedIn) return null;
  const mine = generation;
  const res = await fetchCurrentStay();
  if (mine !== generation) return null; // someone else signed in meanwhile
  failed = !res.ok;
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
    const again = () => {
      if (failed && AppState.currentState === 'active') void refreshStay();
    };
    const timer = setInterval(again, 15_000);
    const back = AppState.addEventListener('change', again);
    return () => {
      clearInterval(timer);
      back.remove();
      listeners.delete(setStay);
    };
  }, []);
  return stay;
}
