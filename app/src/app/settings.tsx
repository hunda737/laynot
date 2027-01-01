import { router } from "expo-router";
import { StyleSheet, View } from "react-native";

import { FadeInUp } from "@/components/motion";
import {
  Button,
  Card,
  Icon,
  Segmented,
  Screen,
  TopBar,
  Txt,
} from "@/components/ui";
import { DESIGN_ORDER, DESIGNS } from "@/designs";
import { useT, type Language } from "@/i18n";
import { isTelegram } from "@/services/telegram";
import { liveOnly, serverConfigured, useWantsLive } from "@/services/api";
import {
  useGame,
  type DataSource,
  type DesignId,
  type ThemePref,
} from "@/store/useGameStore";
import { useSession } from "@/store/useSessionStore";
import { radius, space } from "@/theme/tokens";
import { useTheme } from "@/theme/useTheme";

export default function Settings() {
  const { colors } = useTheme();
  const { t, lang } = useT();
  const themePref = useGame((s) => s.themePref);
  const setLanguage = useGame((s) => s.setLanguage);
  const setThemePref = useGame((s) => s.setThemePref);
  const designPref = useGame((s) => s.designPref);
  const setDesignPref = useGame((s) => s.setDesignPref);
  const live = useWantsLive();
  const setDataSource = useGame((s) => s.setDataSource);
  const session = useSession((s) => s.status);
  const user = useSession((s) => s.user);
  const startSession = useSession((s) => s.start);
  const signOut = useSession((s) => s.signOut);
  const dataHint = !serverConfigured
    ? t("settings.dataLiveUnavailable")
    : live
      ? t("settings.dataLiveHint")
      : t("settings.dataDemoHint");
  const status =
    session === "ready"
      ? t("settings.dataStatusReady", { name: user?.displayName ?? "" })
      : session === "signingIn"
        ? t("settings.dataStatusSigningIn")
        : session === "error"
          ? t("settings.dataStatusError")
          : t("settings.dataStatusSignedOut");

  return (
    <Screen>
      <TopBar title={t("settings.title")} />

      <FadeInUp index={0}>
        <Card>
          <Txt variant="bodyStrong">{t("settings.language")}</Txt>
          <Segmented<Language>
            value={lang}
            onChange={setLanguage}
            options={[
              { value: "en", label: "English" },
              { value: "am", label: "አማርኛ" },
            ]}
          />
        </Card>
      </FadeInUp>

      <FadeInUp index={1}>
        <Card>
          <Txt variant="bodyStrong">{t("settings.theme")}</Txt>
          <Segmented<ThemePref>
            value={themePref}
            onChange={setThemePref}
            options={[
              { value: "system", label: t("settings.themeSystem") },
              { value: "light", label: t("settings.themeLight") },
              { value: "dark", label: t("settings.themeDark") },
            ]}
          />
        </Card>
      </FadeInUp>

      <FadeInUp index={2}>
        <Card>
          <Txt variant="bodyStrong">{t("settings.design")}</Txt>
          <Segmented<DesignId>
            value={designPref}
            onChange={setDesignPref}
            options={DESIGN_ORDER.map((id) => ({
              value: id,
              label: t(DESIGNS[id].label),
            }))}
          />
        </Card>
      </FadeInUp>

      <FadeInUp index={3}>
        <Card>
          <Txt variant="bodyStrong">{t(liveOnly ? "settings.account" : "settings.dataSource")}</Txt>
          {/* A release build has no Demo: only the account's state is shown. */}
          {!liveOnly && (
            <>
              <Segmented<DataSource>
                value={live ? "live" : "demo"}
                onChange={setDataSource}
                options={[
                  { value: "demo", label: t("settings.dataDemo") },
                  { value: "live", label: t("settings.dataLive") },
                ]}
              />
              <Txt variant="small" tone="muted">
                {dataHint}
              </Txt>
            </>
          )}
          {live && (
            <View style={styles.status}>
              <Txt
                variant="small"
                tone={session === "error" ? "danger" : "muted"}
                style={{ flex: 1 }}
              >
                {status}
              </Txt>
              {session === "ready" ? (
                <Button
                  label={t("settings.dataSignOut")}
                  kind="secondary"
                  small
                  onPress={signOut}
                />
              ) : session === "error" ? (
                <Button
                  label={t("settings.dataRetry")}
                  kind="secondary"
                  small
                  onPress={startSession}
                />
              ) : session === "signedOut" ? (
                <Button
                  label={t(isTelegram() ? "settings.dataSignIn" : "openTg.cta")}
                  kind="secondary"
                  small
                  onPress={() => router.push("/signup")}
                />
              ) : null}
            </View>
          )}
        </Card>
      </FadeInUp>

      {!live && (
        <FadeInUp index={4}>
          <Card onPress={() => router.push("/demo")} style={styles.row}>
            <View style={[styles.chip, { backgroundColor: colors.surfaceAlt }]}>
              <Icon name="construct" size={18} color={colors.text} />
            </View>
            <Txt variant="bodyStrong" style={{ flex: 1 }}>
              {t("demo.open")}
            </Txt>
            <Icon name="chevron-forward" size={18} color={colors.textMuted} />
          </Card>
        </FadeInUp>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingVertical: space.md,
  },
  status: { flexDirection: "row", alignItems: "center", gap: space.md },
  chip: {
    width: 38,
    height: 38,
    borderRadius: radius.sm + 2,
    alignItems: "center",
    justifyContent: "center",
  },
});
