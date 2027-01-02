import type { ComponentProps } from "react";
import { cn } from "./lib/utils";

export function Card({ className, ...props }: ComponentProps<"section">) {
  return (
    <section
      className={cn("grid min-w-0 gap-4 rounded-lg bg-card p-5 text-card-foreground shadow-raised *:min-w-0", className)}
      {...props}
    />
  );
}

export function CardHeader({ className, ...props }: ComponentProps<"div">) {
  return (
    <div className={cn("flex flex-wrap items-center justify-between gap-x-4 gap-y-2", className)} {...props} />
  );
}

export function CardTitle({ className, ...props }: ComponentProps<"h2">) {
  return <h2 className={cn("flex min-w-0 items-center gap-2 wrap-anywhere [&_svg]:size-4 [&_svg]:text-muted-foreground", className)} {...props} />;
}

export function CardFooter({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("flex flex-wrap items-center gap-2", className)} {...props} />;
}
