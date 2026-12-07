'use client';
import { createContext, useContext, type ReactNode } from 'react';
import type { PublicConfig } from '../lib/client/auth';

export type StaffRole = 'moderator' | 'admin';

const ConfigContext = createContext<PublicConfig | null>(null);
const StaffContext = createContext<{ userId: string; role: StaffRole } | null>(null);

export function ConfigProvider({
  config,
  children,
}: {
  config: PublicConfig;
  children: ReactNode;
}) {
  return <ConfigContext.Provider value={config}>{children}</ConfigContext.Provider>;
}

export function StaffProvider({
  staff,
  children,
}: {
  staff: { userId: string; role: StaffRole };
  children: ReactNode;
}) {
  return <StaffContext.Provider value={staff}>{children}</StaffContext.Provider>;
}

export function useConfig(): PublicConfig {
  const c = useContext(ConfigContext);
  if (!c) throw new Error('ConfigProvider missing');
  return c;
}

/** The signed-in staff member (inside the staff shell). */
export function useStaff(): { userId: string; role: StaffRole } {
  const s = useContext(StaffContext);
  if (!s) throw new Error('StaffProvider missing');
  return s;
}
