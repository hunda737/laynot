import { PermanentMarker_400Regular, useFonts } from '@expo-google-fonts/permanent-marker';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useMemo } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { LiveRetry } from '@/components/LiveRetry';
import { LiveSessionBridge } from '@/components/LiveSessionBridge';
import { PhoneGate } from '@/components/PhoneGate';
import { ReferralBridge } from '@/components/ReferralBridge';
import { SectionGuard } from '@/components/SectionGuard';
import { TelegramBridge } from '@/components/TelegramBridge';
import { useHydrated } from '@/hooks/useHydrated';
import { mustSharePhone } from '@/lib/completeProfile';
import { useWantsLive } from '@/services/api';
import { initTelegram, isTelegram } from '@/services/telegram';
import { useSession } from '@/store/useSessionStore';
import { useTheme } from '@/theme/useTheme';

// Inside Telegram: open full height right away, while saved progress is still loading.
initTelegram();

export default function RootLayout() {
  const hydrated = useHydrated();
  const live = useWantsLive();
  const launched = useSession((s) => s.launched);
  const sessionStatus = useSession((s) => s.status);
  const user = useSession((s) => s.user);
  const { colors, scheme } = useTheme();
  // The hand-lettered face on the Home points banner. If it fails to load, text falls back to the system font.
  const [fontsLoaded, fontError] = useFonts({ PermanentMarker_400Regular });
  const fontsReady = fontsLoaded || !!fontError;

  const navTheme = useMemo(() => {
    const base = scheme === 'dark' ? DarkTheme : DefaultTheme;
    return {
      ...base,
      colors: {
        ...base.colors,
        primary: colors.primary,
        background: colors.bg,
        card: colors.surface,
        text: colors.text,
        border: colors.border,
      },
    };
  }, [scheme, colors]);

  if (!hydrated || !fontsReady) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg }}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }

  // Live mode: the first sign-in attempt after launch finishes before any screen shows.
  if (live && !launched) {
    return (
      <>
        <LiveSessionBridge />
        {sessionStatus === 'error' ? (
          <LiveRetry />
        ) : (
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg }}>
            <ActivityIndicator color={colors.primary} />
          </View>
        )}
      </>
    );
  }

  if (user && mustSharePhone(live, isTelegram(), user)) {
    return (
      <>
        <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
        <LiveSessionBridge />
        <PhoneGate user={user} />
      </>
    );
  }

  return (
    <ThemeProvider value={navTheme}>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      <LiveSessionBridge />
      <TelegramBridge />
      <ReferralBridge />
      <SectionGuard />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg } }}>
        <Stack.Screen name="daily/play" options={{ gestureEnabled: false, animation: 'fade' }} />
        <Stack.Screen name="daily/result" options={{ animation: 'fade' }} />
        <Stack.Screen name="signup" options={{ presentation: 'modal' }} />
      </Stack>
    </ThemeProvider>
  );
}
