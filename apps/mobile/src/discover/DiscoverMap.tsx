import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import MapView, { Marker, PROVIDER_GOOGLE, type Region } from 'react-native-maps';
import {
  bboxParam,
  groupPins,
  MAP_DEBOUNCE_MS,
  pinsCapped,
  NCR_REGION,
  regionInNcr,
  type MapPin,
  type PinGroup,
} from '@flatrimony/client';
import { formatINR } from '@flatrimony/i18n';
import { config } from '../config';
import { textStyle, theme } from '../theme';
import { useT } from '../useT';
import { SecondaryButton } from '../ui/buttons';
import { Notice } from '../ui/Notice';
import { fetchMapPins } from './api';

/** The Map toggle shows only in an Android build made with a Maps key (FR-DISC-01, T16.5). */
export const mapAvailable = config.mapEnabled;

/**
 * Discover's map (FR-DISC-01): rooms at their ~500 m public grid points, on Google Maps. The pins
 * come from `GET /discover/map`, the deck's own visibility and ranking, so a room hidden from the
 * deck (women-only, blocked, swiped) is not here either. Never an address or an exact point.
 */
export function DiscoverMap({ onOpen }: { onOpen: (pin: MapPin) => void }) {
  const { t, locale } = useT();
  const [pins, setPins] = useState<MapPin[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [selected, setSelected] = useState<PinGroup | null>(null);
  const last = useRef(bboxParam(NCR_REGION));
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const load = useCallback(async (bbox: string) => {
    last.current = bbox;
    setStatus((s) => (s === 'ready' ? s : 'loading'));
    const res = await fetchMapPins(bbox);
    // A newer region was asked for meanwhile: this answer is stale.
    if (last.current !== bbox) return;
    if (!res) return setStatus('error');
    setPins(res.pins);
    setStatus('ready');
    setSelected(null);
  }, []);

  useEffect(() => {
    void load(bboxParam(NCR_REGION));
    return () => clearTimeout(timer.current);
  }, [load]);

  const groups = useMemo(() => groupPins(pins), [pins]);
  const onRegion = (region: Region) => {
    // Wait for the map to settle: a pan or zoom fires many changes in a row.
    clearTimeout(timer.current);
    if (regionInNcr(region))
      timer.current = setTimeout(() => void load(bboxParam(region)), MAP_DEBOUNCE_MS);
  };

  return (
    <View style={styles.wrap} testID="discover-map">
      <MapView
        style={styles.map}
        provider={PROVIDER_GOOGLE}
        initialRegion={NCR_REGION}
        onRegionChangeComplete={onRegion}
        onPress={() => setSelected(null)}
        accessibilityLabel={t('discover.map.label')}
        toolbarEnabled={false}
        rotateEnabled={false}
        showsPointsOfInterests={false}
      >
        {groups.map((g) => (
          <Marker
            key={g.key}
            coordinate={{ latitude: g.location.lat, longitude: g.location.lng }}
            onPress={() => setSelected(g)}
            title={
              g.pins.length > 1
                ? t('discover.map.group', { count: g.pins.length })
                : t('discover.map.pin', {
                    rent: formatINR(g.pins[0]!.rentPerPersonInr, locale),
                  })
            }
          />
        ))}
      </MapView>
      <View style={styles.top} pointerEvents="box-none">
        <Text style={[textStyle('caption', locale), styles.note]}>{t('discover.map.note')}</Text>
        {status === 'loading' ? (
          <ActivityIndicator
            color={theme.color.brand.primary}
            accessibilityLabel={t('discover.map.loading')}
          />
        ) : null}
        {status === 'error' ? (
          <View style={styles.error}>
            <Notice tone="error" locale={locale} message={t('discover.map.error')} />
            <SecondaryButton
              label={t('discover.map.retry')}
              onPress={() => void load(last.current)}
              locale={locale}
              trailingArrow={false}
            />
          </View>
        ) : null}
        {status === 'ready' && pinsCapped(pins.length) ? (
          <Text style={[textStyle('caption', locale), styles.note]}>
            {t('discover.map.zoomIn')}
          </Text>
        ) : null}
        {status === 'ready' && groups.length === 0 ? (
          <Text style={[textStyle('body', locale), styles.note]}>{t('discover.map.empty')}</Text>
        ) : null}
      </View>
      {selected ? (
        <View style={styles.sheet} testID="discover-map-sheet">
          {selected.pins.length > 1 ? (
            <Text style={textStyle('h3', locale)}>
              {t('discover.map.group', { count: selected.pins.length })}
            </Text>
          ) : null}
          {selected.pins.map((p) => (
            <Pressable
              key={p.listingId}
              style={styles.row}
              onPress={() => onOpen(p)}
              accessibilityRole="button"
              testID={`discover-map-pin-${p.listingId}`}
            >
              <Text style={textStyle('body', locale)}>
                {t('discover.map.row', {
                  rent: formatINR(p.rentPerPersonInr, locale),
                  score: p.score,
                })}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, borderRadius: theme.radius.lg, overflow: 'hidden', minHeight: 320 },
  map: { ...StyleSheet.absoluteFill },
  top: { padding: theme.space['3'], gap: theme.space['2'] },
  note: {
    alignSelf: 'flex-start',
    backgroundColor: theme.color.bg.surface,
    color: theme.color.text.secondary,
    paddingHorizontal: theme.space['3'],
    paddingVertical: theme.space['2'],
    borderRadius: theme.radius.md,
  },
  error: { gap: theme.space['2'] },
  sheet: {
    position: 'absolute',
    left: theme.space['3'],
    right: theme.space['3'],
    bottom: theme.space['3'],
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.space['4'],
    gap: theme.space['2'],
  },
  row: { minHeight: 48, justifyContent: 'center' },
});
