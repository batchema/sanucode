import type { MobileAnnotationAction } from "@t3tools/client-runtime/html-render-citation";
import { themeColorWithAlpha } from "@t3tools/shared/mobileTheme";
import { type SharedViewProps, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";

/** The buttons for marking up an HTML render or an image. */
export function AnnotationToolbar(props: {
  readonly actions: ReadonlyArray<MobileAnnotationAction>;
  readonly onAction: (id: MobileAnnotationAction["id"]) => void;
  readonly layout?: SharedViewProps["layout"];
}) {
  const m = useMessages();
  const colors = useTheme();
  return (
    <View
      layout={{ ...props.layout, flexDirection: "row" }}
      style={{ background: colors.card, cornerRadius: 12 }}
    >
      {props.actions.map(({ id, label, icon, active, disabled }) => (
        <Pressable
          key={id}
          accessibilityTitle={m(label)}
          disabled={disabled}
          onPress={() => props.onAction(id)}
          layout={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
          style={{
            background: active ? themeColorWithAlpha(colors.primary, 0.18) : colors.card,
            cornerRadius: 12,
            opacity: disabled ? 0.4 : 1,
          }}
        >
          <Icon name={icon} size={18} color={colors.foreground} />
        </Pressable>
      ))}
    </View>
  );
}
