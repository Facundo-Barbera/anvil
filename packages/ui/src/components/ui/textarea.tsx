import { Textarea as TextareaPrimitive } from "@ui-sdk/react/textarea";
import type { ComponentProps } from "react";
import { cn } from "@anvil/ui/lib/utils";

export function Textarea({ className, ...props }: ComponentProps<typeof TextareaPrimitive>) {
  return (
    <TextareaPrimitive
      className={cn(
        "field-sizing-content max-h-64 min-h-16 w-full min-w-0 resize-y rounded-md bg-secondary px-3 py-2 text-sm font-normal placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:text-muted-foreground touch:text-heading",
        className,
      )}
      {...props}
    />
  );
}
