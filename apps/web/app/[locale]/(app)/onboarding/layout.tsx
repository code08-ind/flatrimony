import type { ReactNode } from 'react';
import { OnboardingGate } from '../../../../components/OnboardingGate';
import { MeProvider } from '../../../../lib/client/me';
import { requireSession } from '../../../../lib/server/require-session';

/** Onboarding needs a session; which step to show is decided from the profile (OnboardingGate). */
export default async function OnboardingLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  await requireSession(locale);
  return (
    <MeProvider>
      <OnboardingGate>{children}</OnboardingGate>
    </MeProvider>
  );
}
