import * as Schema from "effect/Schema";

import { ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { THREAD_JUMP_KEYBINDING_COMMANDS } from "./keybindings.ts";
import {
  AppearanceContrast,
  ChatWidth,
  CodeFontSize,
  DiffColorScheme,
  DiffLayout,
  GlassOpacity,
  HtmlPreviewWidth,
  InterfaceFontSize,
  PanelAnimationDurationMs,
  PromptFontSize,
  SidebarProjectSortOrder,
  TerminalFontSize,
  TimestampFormat,
} from "./settings.ts";

const presentation = {
  sidebarRowLayout: Schema.optionalKey(Schema.Record(Schema.String, Schema.Array(Schema.String))),
  sidebarWorkingShelfEnabled: Schema.optionalKey(Schema.Boolean),
  boringSidebarEnabled: Schema.optionalKey(Schema.Boolean),
  boringSidebarMultilineRows: Schema.optionalKey(Schema.Boolean),
  sidebarThreadGroupTint: Schema.optionalKey(Schema.Boolean),
  sidebarProjectSortOrder: Schema.optionalKey(SidebarProjectSortOrder),
  chatWidth: Schema.optionalKey(ChatWidth),
  htmlPreviewWidth: Schema.optionalKey(HtmlPreviewWidth),
  wordWrap: Schema.optionalKey(Schema.Boolean),
  timestampFormat: Schema.optionalKey(TimestampFormat),
  diffColorScheme: Schema.optionalKey(DiffColorScheme),
  diffLayout: Schema.optionalKey(DiffLayout),
  diffFilesCollapsed: Schema.optionalKey(Schema.Boolean),
  diffIgnoreWhitespace: Schema.optionalKey(Schema.Boolean),
  sharedPanelWidth: Schema.optionalKey(Schema.Boolean),
  threadDetailsOpenByDefault: Schema.optionalKey(Schema.Boolean),
  mathRenderingEnabled: Schema.optionalKey(Schema.Boolean),
  appearanceContrast: Schema.optionalKey(AppearanceContrast),
  glassOpacity: Schema.optionalKey(GlassOpacity),
  panelAnimationDurationMs: Schema.optionalKey(PanelAnimationDurationMs),
  fontSizeInterface: Schema.optionalKey(InterfaceFontSize),
  fontSizePrompt: Schema.optionalKey(PromptFontSize),
  fontSizeCode: Schema.optionalKey(CodeFontSize),
  fontSizeTerminal: Schema.optionalKey(TerminalFontSize),
};
export const ClientPreferenceKey = Schema.Literals(
  Object.keys(presentation) as Array<keyof typeof presentation>,
);
export type ClientPreferenceKey = typeof ClientPreferenceKey.Type;
export const ClientPreferencePatch = Schema.Struct(presentation);
export type ClientPreferencePatch = typeof ClientPreferencePatch.Type;
export const ClientPreferenceResult = Schema.Struct({
  values: ClientPreferencePatch,
  workingSectionActive: Schema.optionalKey(Schema.Boolean),
  blockedBy: Schema.optionalKey(Schema.Literal("boringSidebarEnabled")),
});
export type ClientPreferenceResult = typeof ClientPreferenceResult.Type;

/**
 * These change only the window's own view, so they run on any screen. The rest act on the
 * thread or draft on screen, so they run only while it belongs to the agent's environment.
 */
const viewCommands = [
  "sidebar.toggle",
  "navigation.back",
  "navigation.forward",
  "workspace.focusNext",
  "workspace.focusPrevious",
  "commandPalette.toggle",
  "theme.select",
  "appearance.cycle",
  "themeEditor.toggle",
  "thread.previous",
  "thread.next",
  "usage.open",
  "usage.cost",
  "usage.tokens",
  "usage.limits",
  "usage.period.day",
  "usage.period.week",
  "usage.period.month",
  "usage.period.quarter",
] as const;
export const VIEW_ONLY_APP_COMMANDS: ReadonlySet<string> = new Set(viewCommands);

// New keyboard commands need a separate decision before an agent may invoke or bind them.
export const AppCommand = Schema.Literals([
  ...viewCommands,
  ...THREAD_JUMP_KEYBINDING_COMMANDS,
  "terminal.toggle",
  "terminal.previous",
  "terminal.next",
  "rightPanel.toggle",
  "rightPanel.new",
  "threadPanel.toggle",
  "rightPanel.toggleMaximized",
  "diff.toggle",
  "preview.toggle",
  "preview.refresh",
  "preview.focusUrl",
  "preview.zoomIn",
  "preview.zoomOut",
  "preview.resetZoom",
  "preview.find",
  "filePicker.toggle",
  "projectSearch.toggle",
  "chat.find",
  "thread.previousTurn",
  "thread.nextTurn",
  "thread.recent.next",
  "thread.recent.previous",
  "thread.showPullRequests",
]);
export type AppCommand = typeof AppCommand.Type;

const APP_SETTINGS_SECTIONS = [
  "general",
  "appearance",
  "chat",
  "diffs",
  "keybindings",
  "voice",
  "snap-shot",
  "providers",
  "tools",
  "threads",
  "projects",
  "browser",
  "devices",
  "scheduled-tasks",
  "source-control",
  "worktrees",
  "connections",
  "access",
  "secrets",
  "maintenance",
  "diagnostics",
  "labs",
  "about",
  "archived",
] as const;
export const AppSettingsSection = Schema.Literals(APP_SETTINGS_SECTIONS);
export type AppSettingsSection = typeof AppSettingsSection.Type;

/** A page of the user's window. A thread is always one from the agent's environment. */
export const AppDestination = Schema.Union([
  Schema.Struct({ page: Schema.Literal("thread"), threadId: ThreadId }),
  Schema.Struct({ page: Schema.Literal("settings"), section: Schema.optional(AppSettingsSection) }),
  Schema.Struct({ page: Schema.Literals(["usage", "pull-requests"]) }),
]);
export type AppDestination = typeof AppDestination.Type;

export const AppAction = Schema.Union([
  Schema.TaggedStruct("preferences.read", { keys: Schema.NonEmptyArray(ClientPreferenceKey) }),
  Schema.TaggedStruct("preferences.update", { patch: ClientPreferencePatch }),
  Schema.TaggedStruct("command", { command: AppCommand }),
  Schema.TaggedStruct("navigate", { to: AppDestination }),
]);
export type AppAction = typeof AppAction.Type;

export const AppControlRequest = Schema.Struct({
  requestId: TrimmedNonEmptyString,
  originBound: Schema.optionalKey(Schema.Literal(true)),
  action: AppAction,
});
export type AppControlRequest = typeof AppControlRequest.Type;

export const AppControlSubscribeInput = Schema.Struct({
  /** Whether the window is in use as it subscribes, so a background reconnect is not. */
  focused: Schema.Boolean,
  clientControl: Schema.optionalKey(Schema.Boolean),
});
export type AppControlSubscribeInput = typeof AppControlSubscribeInput.Type;

export const AppControlResult = Schema.Union([
  ClientPreferenceResult,
  Schema.Literals([
    "disabled",
    "save-failed",
    "unsupported",
    "conflict",
    "ran",
    /** Nothing on screen handles the command right now, or the window has no such page. */
    "not-handled",
    /** The window isn't showing a thread or draft from the agent's environment. */
    "other-environment",
  ]),
]);
export type AppControlResult = typeof AppControlResult.Type;

export const AppControlResponseInput = Schema.Struct({
  requestId: TrimmedNonEmptyString,
  result: AppControlResult,
});
export type AppControlResponseInput = typeof AppControlResponseInput.Type;
