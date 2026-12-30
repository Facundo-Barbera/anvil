import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import type { ComponentProps } from "react";
import { cn } from "./cn";

const buttonVariants = cva(
  "inline-flex min-h-8 shrink-0 items-center justify-center gap-2 rounded-md px-3 py-1 text-sm font-medium no-underline disabled:cursor-not-allowed disabled:bg-tint disabled:text-muted-foreground/75 max-md:min-h-11 [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary: "bg-primary text-primary-foreground hover:not-disabled:bg-primary/85",
        soft: "bg-tint text-foreground hover:not-disabled:bg-tint-strong",
        ghost:
          "px-2 text-muted-foreground hover:not-disabled:bg-tint hover:not-disabled:text-foreground aria-expanded:bg-tint aria-expanded:text-foreground disabled:bg-transparent",
      },
    },
    defaultVariants: { variant: "soft" },
  },
);

type ButtonProps = ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean };

export function Button({ asChild, className, variant, type = "button", ...props }: ButtonProps) {
  const classes = cn(buttonVariants({ variant }), className);
  if (asChild) return <Slot.Root className={classes} {...props} />;
  return <button type={type} className={classes} {...props} />;
}
