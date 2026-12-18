'use client';

import { useCallback, useEffect, useState } from 'react';
import { VideoTour, VideoTourState } from '@flatrimony/shared';
import { api } from '../../lib/client/api';
import { useT } from '../../lib/client/app-context';
import { Notice } from '../ui';

const POLL_MS = 15_000;

/**
 * Live video tours in the chat on the website (FR-SAFE-06): offered when one of the two is
 * relocating. Starting one opens the provider's room in a new tab (opened during the click, for
 * popup blockers) and tells the other member; while a tour is on, both see it here with Join and
 * End. Checked every 15 s while the tab is visible. The vendor is Blocked: locally a test room
 * stands in.
 */
export function VideoTourBar({
  matchId,
  meId,
  name,
}: {
  matchId: string;
  meId: string;
  name: string;
}) {
  const { t } = useT();
  const [state, setState] = useState<VideoTourState | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api(`/matches/${encodeURIComponent(matchId)}/video-tour`);
      const parsed = VideoTourState.safeParse(res.body);
      if (res.status === 200 && parsed.success) setState(parsed.data);
    } catch {
      // Next time.
    }
  }, [matchId]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  if (!state?.allowed) return null;

  const start = async () => {
    if (busy) return;
    const tab = window.open('', '_blank');
    if (tab) tab.opener = null;
    setBusy(true);
    setFailed(false);
    try {
      const res = await api(`/matches/${encodeURIComponent(matchId)}/video-tours`, {
        method: 'POST',
      });
      const tour = VideoTour.safeParse(res.body);
      if (res.status !== 201 || !tour.success) {
        tab?.close();
        return setFailed(true);
      }
      if (tab) tab.location.href = tour.data.joinUrl;
      setState({ allowed: true, tour: tour.data });
    } catch {
      tab?.close();
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const end = async () => {
    setBusy(true);
    try {
      await api(`/matches/${encodeURIComponent(matchId)}/video-tours/end`, { method: 'POST' });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
      void load();
    }
  };

  const tour = state.tour;
  return (
    <div className="video-tour" data-testid="video-tour">
      {failed ? <Notice tone="error">{t('chat.videoTour.error')}</Notice> : null}
      {tour ? (
        <div className="panel video-tour-live" data-testid="video-tour-live">
          <p className="label" role="status">
            {tour.startedBy && tour.startedBy !== meId
              ? t('chat.videoTour.liveBy', { name })
              : t('chat.videoTour.live')}
          </p>
          <p className="muted small">{t('chat.videoTour.notice')}</p>
          <div className="share-bar">
            <a
              className="btn btn-primary"
              href={tour.joinUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="video-tour-join"
            >
              {t('chat.videoTour.join')}
            </a>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void end()}
              disabled={busy}
              data-testid="video-tour-end"
            >
              {t('chat.videoTour.end')}
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="share-chip"
          onClick={() => void start()}
          disabled={busy}
          data-testid="video-tour-start"
        >
          {t('chat.videoTour.start')}
          <span className="visually-hidden">: {t('chat.videoTour.hint')}</span>
        </button>
      )}
    </div>
  );
}
