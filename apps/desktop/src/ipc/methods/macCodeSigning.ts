import { MacCodeSigningPreference, MacCodeSigningState } from "@t3tools/contracts/ipc";
import { listMacSigningIdentities } from "@t3tools/shared/macCodeSigning";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { DesktopAppSettings } from "../../settings/DesktopAppSettings.ts";
import * as IpcChannels from "../channels.ts";
import { makeIpcMethod } from "../DesktopIpc.ts";

export const getMacCodeSigning = makeIpcMethod({
  channel: IpcChannels.GET_MAC_CODE_SIGNING_CHANNEL,
  payload: Schema.Void,
  result: MacCodeSigningState,
  handler: Effect.fn("desktop.ipc.getMacCodeSigning")(function* () {
    const settings = yield* DesktopAppSettings;
    const selection = (yield* settings.get).macCodeSigning;
    const identities = yield* listMacSigningIdentities().pipe(Effect.orElseSucceed(() => null));
    return { selection, identities };
  }),
});

export const setMacCodeSigning = makeIpcMethod({
  channel: IpcChannels.SET_MAC_CODE_SIGNING_CHANNEL,
  payload: MacCodeSigningPreference,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.setMacCodeSigning")(function* (selection) {
    const settings = yield* DesktopAppSettings;
    yield* settings.setMacCodeSigning(selection);
  }),
});
