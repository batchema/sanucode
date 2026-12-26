import {
  listenForClientControl,
  manageClientControl,
  mobilePresentation,
  mobilePresentationPatch,
} from "@t3tools/client-runtime/rpc";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useState } from "react";
import { useGT } from "gt-react-native";
import { Alert, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Toast } from "../../components/ui/Toast";
import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";

function read() {
  const prefs = appAtomRegistry.get(mobilePreferencesAtom);
  return AsyncResult.isSuccess(prefs) ? prefs.value : undefined;
}

export function ClientControl() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const [undo, setUndo] = useState<() => Promise<void>>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Expire the active toast, resetting the timer after a second change.
  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => setUndo(undefined), 30000);
    return () => clearTimeout(timer);
  }, [undo]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Maintain the live control subscription for each authorized environment.
  useEffect(() => {
    const enabled = () => read()?.clientControlEnvironments ?? [];
    return manageClientControl(
      enabled,
      (sync) => appAtomRegistry.subscribe(mobilePreferencesAtom, sync),
      (id) =>
        appAtomRegistry.mount(
          connectionAtomRuntime.atom(
            listenForClientControl(id, {
              allowed: (env) => enabled().includes(env),
              read: () => mobilePresentation(read() ?? {}),
              save: async (patch, current) => {
                if (!current()) return;
                const saved = await runAtomCommand(appAtomRegistry, saveMobilePreferences, {
                  transform: (stored) =>
                    current(
                      mobilePresentation(stored),
                      stored.clientControlEnvironments?.includes(id) ?? false,
                    )
                      ? mobilePresentationPatch(patch)
                      : {},
                });
                if (!AsyncResult.isSuccess(saved)) throw new Error("Save failed");
              },
              changed: (action) =>
                setUndo((previous) => async () => {
                  await action();
                  await previous?.();
                }),
            }),
          ),
        ),
    );
  }, []);
  return undo ? (
    <View className="absolute inset-x-4" style={{ bottom: insets.bottom + 88 }}>
      <Toast
        message={gt`Agent changed display settings`}
        action={{
          label: gt`Undo`,
          onPress: () => {
            setUndo(undefined);
            void undo().catch(() => Alert.alert(gt`Could not save settings`));
          },
        }}
        onDismiss={() => setUndo(undefined)}
      />
    </View>
  ) : null;
}
