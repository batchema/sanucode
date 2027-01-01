import type { MobileAnnotationAction } from "@t3tools/client-runtime/html-render-citation";
import { useMessages } from "gt-react-native";
import { Pressable, View, type StyleProp, type ViewStyle } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { cn } from "../../lib/cn";
import { useHtmlRenderTheme } from "./useHtmlRenderTheme";

/** The buttons for marking up an HTML render or an image. */
export function AnnotationToolbar(props: {
  readonly actions: ReadonlyArray<MobileAnnotationAction>;
  readonly onAction: (id: MobileAnnotationAction["id"]) => void;
  readonly className?: string;
  readonly style?: StyleProp<ViewStyle>;
}) {
  const m = useMessages();
  const { variables } = useHtmlRenderTheme();
  return (
    <View
      className={cn("flex-row rounded-xl bg-card shadow-sm", props.className)}
      style={props.style}
    >
      {props.actions.map(({ id, label, icon, active, disabled }) => (
        <Pressable
          key={id}
          accessibilityRole="button"
          accessibilityLabel={m(label)}
          accessibilityState={{ disabled, selected: active }}
          disabled={disabled}
          onPress={() => props.onAction(id)}
          className="items-center justify-center rounded-xl"
          style={{
            width: 44,
            height: 44,
            backgroundColor: active ? variables["--accent-surface"] : undefined,
            opacity: disabled ? 0.4 : 1,
          }}
        >
          <SymbolView
            name={icon}
            size={18}
            tintColor={variables[active ? "--accent-surface-foreground" : "--foreground"]}
            type="monochrome"
          />
        </Pressable>
      ))}
    </View>
  );
}
