import {
  listenForClientControl,
  manageClientControl,
  mobilePresentation,
  mobilePresentationPatch,
} from "@t3tools/client-runtime/rpc";
import { msg } from "gt-i18n";
import { useEffect } from "react";
import { connectionAtomRuntime } from "../../connection/runtime.ts";
import { m } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { preferencesAtom, readPreferences, savePreferences } from "../../state/preferences.ts";
import { showToast, showAlert } from "../../ui/uikit.ts";

export function ClientControl() {
  // Maintain the live control subscription for each authorized environment.
  useEffect(() => {
    let previous: (() => Promise<void>) | undefined;
    const enabled = () => readPreferences().clientControlEnvironments;
    return manageClientControl(
      enabled,
      (sync) => appAtomRegistry.subscribe(preferencesAtom, sync),
      (id) =>
        appAtomRegistry.mount(
          connectionAtomRuntime.atom(
            listenForClientControl(id, {
              allowed: (env) => enabled().includes(env),
              read: () => mobilePresentation(readPreferences()),
              save: async (patch, current) => {
                if (current()) await savePreferences(mobilePresentationPatch(patch));
              },
              changed: (action) => {
                const prior = previous;
                const undo = async () => {
                  await action();
                  await prior?.();
                };
                previous = undo;
                showToast({
                  message: m(msg("Agent changed display settings")),
                  actionTitle: m(msg("Undo")),
                  onAction: () => {
                    previous = undefined;
                    void undo().catch(() => showAlert(m(msg("Could not save settings")), ""));
                  },
                  onDismiss: () => {
                    if (previous === undo) previous = undefined;
                  },
                });
              },
            }),
          ),
        ),
    );
  }, []);
  return null;
}
