import type { ComponentProps, ReactNode } from "react";
import { Switch } from "./components/ui/switch";

// The text beside it says the state, such as "Write: On", and pressing it changes that.
export function SwitchField({ children, ...props }: Omit<ComponentProps<typeof Switch>, "children" | "className"> & { children: ReactNode }) {
  return (
    <label className="inline-flex min-h-8 max-w-full cursor-pointer items-center gap-2 py-1 text-sm font-medium has-disabled:cursor-not-allowed has-disabled:text-muted-foreground touch:min-h-11">
      <Switch {...props} />
      <span className="min-w-0">{children}</span>
    </label>
  );
}
