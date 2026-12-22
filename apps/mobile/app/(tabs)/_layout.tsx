import { Redirect, Tabs } from 'expo-router';
import { useSession } from '../../src/auth/session';
import { useMe } from '../../src/me';
import { badgeText, isComplete } from '@flatrimony/client';
import { useNotifications } from '../../src/notifications/NotificationsProvider';
import { usePlayRecovery } from '../../src/payments/usePlayRecovery';
import { useCurrentStay } from '../../src/stay/status';
import { ProfileLoadError } from '../../src/ui/ProfileLoadError';
import { useTranslation } from 'react-i18next';
import { theme } from '../../src/theme';
import { Buildings, Compass, House, HouseLine, User } from '../../src/ui/icons';

/**
 * v1.0 tabs (docs/06 §5.1): Discover, Rishtas, My Flat (have_room) / Saved (seekers), Profile.
 * Icons as docs/06 §5.1: Compass, two houses (Buildings), House, User; filled when active.
 * The floating glass dock is still to come.
 */
export default function TabsLayout() {
  const { t } = useTranslation();
  const { session, loading } = useSession();
  const me = useMe();
  const { unread } = useNotifications();
  // Ghar (v1.1, docs/06 §5.1) shows while the member lives in an active stay.
  const stay = useCurrentStay();
  usePlayRecovery(!!session);
  if (loading) return null;
  if (!session) return <Redirect href="/welcome" />;
  // Until the profile is known the tabs stay hidden; an unfinished profile goes to onboarding.
  if (me.status === 'idle' || (me.status === 'loading' && !me.me)) return null;
  if (me.status === 'error') return <ProfileLoadError onRetry={() => void me.refresh()} />;
  if (!isComplete(me.me)) return <Redirect href="/onboarding" />;
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: theme.color.brand.primary,
        tabBarInactiveTintColor: theme.color.text.secondary,
        tabBarStyle: { backgroundColor: theme.color.bg.surface, minHeight: theme.size.dock },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: t('tabs.discover'),
          tabBarIcon: ({ color, size, focused }) => (
            <Compass color={String(color)} size={size} weight={focused ? 'fill' : 'regular'} />
          ),
        }}
      />
      <Tabs.Screen
        name="rishtas"
        options={{
          title: t('tabs.rishtas'),
          tabBarIcon: ({ color, size, focused }) => (
            <Buildings color={String(color)} size={size} weight={focused ? 'fill' : 'regular'} />
          ),
        }}
      />
      <Tabs.Screen
        name="my-flat"
        options={{
          title: t('tabs.myFlat'),
          tabBarIcon: ({ color, size, focused }) => (
            <House color={String(color)} size={size} weight={focused ? 'fill' : 'regular'} />
          ),
        }}
      />
      <Tabs.Screen
        name="ghar"
        options={{
          title: t('tabs.ghar'),
          href: stay?.status === 'active' ? '/ghar' : null,
          tabBarIcon: ({ color, size, focused }) => (
            <HouseLine color={String(color)} size={size} weight={focused ? 'fill' : 'regular'} />
          ),
        }}
      />
      <Tabs.Screen
        name="profile"
        // The unread notifications (FR-NOTIF-02); the centre is under Profile.
        options={{
          title: t('tabs.profile'),
          tabBarBadge: badgeText(unread),
          tabBarIcon: ({ color, size, focused }) => (
            <User color={String(color)} size={size} weight={focused ? 'fill' : 'regular'} />
          ),
        }}
      />
    </Tabs>
  );
}
