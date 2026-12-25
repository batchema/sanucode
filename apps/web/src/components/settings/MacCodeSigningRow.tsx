import type { MacCodeSigningState } from "@t3tools/contracts/ipc";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Button } from "../ui/button";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function MacCodeSigningRow() {
  const gt = useGT();
  const setting = useSearchableSetting()("mac-code-signing");
  const bridge = window.desktopBridge?.macCodeSigning;
  const [state, setState] = useState<MacCodeSigningState | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const load = () => {
    if (!bridge) return;
    void bridge.getState().then(setState, () => setFailed(true));
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the local Keychain when About opens.
  useEffect(load, [bridge]);

  if (!bridge) return null;
  const automatic = gt`Automatic`;
  const adHoc = gt`Ad hoc`;
  const identities = state?.identities ?? [];
  const selection = state?.selection;
  const items = [
    { value: "auto", label: automatic },
    { value: "adhoc", label: adHoc },
    ...identities.map(({ fingerprint, name }) => ({
      value: fingerprint,
      label: identities.some((other) => other.name === name && other.fingerprint !== fingerprint)
        ? `${name} · ${fingerprint.slice(-8)}`
        : name,
    })),
  ];
  const current = items.find((item) => item.value === selection);
  const unavailable = state && !current;
  const description = failed
    ? gt`Couldn’t update code signing.`
    : state?.identities === null && selection !== "adhoc"
      ? gt`Couldn’t read certificates from Keychain.`
      : unavailable
        ? gt`Certificate unavailable. Choose another option before building.`
        : selection === "adhoc" || (selection === "auto" && identities.length !== 1)
          ? gt`The next build will use ad hoc signing. macOS may ask for access after updates.`
          : gt`Sign the next build on this Mac with Apple Development to keep Keychain access.`;
  const save = (value: string | null) => {
    if (!value || !state || value === selection || saving) return;
    setSaving(true);
    setFailed(false);
    void bridge
      .setSelection(value)
      .then(
        () => setState({ ...state, selection: value }),
        () => setFailed(true),
      )
      .finally(() => setSaving(false));
  };
  return (
    <SettingsRow
      {...setting}
      description={description}
      control={
        failed && !state ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setFailed(false);
              load();
            }}
          >{gt`Retry`}</Button>
        ) : (
          <Select items={items} value={selection ?? null} onValueChange={save}>
            <SelectTrigger
              size="sm"
              className="w-full sm:w-40"
              aria-label={setting.title}
              disabled={!state || saving}
            >
              <SelectValue>
                {!state
                  ? gt`Loading…`
                  : (current?.label.replace(/^Apple Development: /u, "") ?? gt`Unavailable`)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {items.map(({ value, label }) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        )
      }
    />
  );
}
