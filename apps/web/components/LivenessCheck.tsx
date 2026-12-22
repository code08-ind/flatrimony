'use client';

import dynamic from 'next/dynamic';
import { useState } from 'react';
import { t, type Locale } from '@flatrimony/i18n';
import type { LivenessConfig } from '../lib/server/liveness';
import { api } from '../lib/client/api';

// The detector (camera, face models, Amplify UI) is heavy: it loads only on this page.
const Detector = dynamic(() => import('./LivenessDetector'), { ssr: false });

type Phase = 'running' | 'done' | 'failed';

/** The selfie check page's body (T16.3). The API, not this page, decides how the check went. */
export function LivenessCheck({
  locale,
  sessionId,
  config,
}: {
  locale: Locale;
  sessionId: string;
  config: LivenessConfig | null;
}) {
  const [phase, setPhase] = useState<Phase>('running');
  const [saving, setSaving] = useState(false);

  const complete = async () => {
    setSaving(true);
    try {
      // Tells the API to fetch the result from AWS; the answer carries no outcome.
      const res = await api('/liveness/complete', { method: 'POST', body: { sessionId }, locale });
      setPhase(res.status === 200 ? 'done' : 'failed');
    } catch {
      setPhase('failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <main style={{ maxWidth: 520, margin: '0 auto', padding: '1.5rem 1rem' }}>
      <h1>{t(locale, 'liveness.title')}</h1>
      {!config ? (
        <p role="alert">{t(locale, 'liveness.unavailable')}</p>
      ) : phase === 'done' ? (
        <p role="status">{t(locale, 'liveness.done')}</p>
      ) : phase === 'failed' ? (
        <p role="alert">{t(locale, 'liveness.failed')}</p>
      ) : (
        <>
          <p>{t(locale, 'liveness.intro')}</p>
          {saving ? <p role="status">{t(locale, 'liveness.checking')}</p> : null}
          <Detector
            sessionId={sessionId}
            region={config.region}
            identityPoolId={config.identityPoolId}
            onComplete={complete}
            onError={() => setPhase('failed')}
          />
        </>
      )}
    </main>
  );
}
