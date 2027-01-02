import { Input as InputPrimitive } from "@ui-sdk/react/input";
import type { ComponentProps } from "react";
import { cn } from "@anvil/ui/lib/utils";

export function Input({ className, ...props }: ComponentProps<typeof InputPrimitive>) {
  return (
    <InputPrimitive
      className={cn(
        "min-h-8 w-full min-w-0 rounded-md bg-secondary px-3 py-1 text-sm font-normal placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:text-muted-foreground touch:min-h-11 touch:text-heading",
        className,
      )}
      {...props}
    />
  );
}
