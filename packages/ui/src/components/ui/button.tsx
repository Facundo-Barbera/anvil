import { Button as ButtonPrimitive } from "@ui-sdk/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "@anvil/ui/lib/utils";

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-md text-sm font-medium no-underline disabled:cursor-not-allowed disabled:text-muted-foreground/75 [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:not-disabled:bg-primary/85 disabled:bg-secondary",
        outline: "border border-input bg-background text-foreground hover:not-disabled:bg-accent aria-expanded:bg-accent",
        secondary: "bg-secondary text-secondary-foreground hover:not-disabled:bg-accent",
        ghost: "text-muted-foreground hover:not-disabled:bg-secondary hover:not-disabled:text-foreground aria-expanded:bg-secondary aria-expanded:text-foreground",
        // Its icon says that it destroys something. The color only repeats it.
        destructive: "border border-destructive bg-background text-destructive hover:not-disabled:bg-accent",
        link: "text-link underline decoration-1 underline-offset-4",
      },
      size: {
        default: "min-h-8 px-3 py-1 touch:min-h-11",
        xs: "min-h-6 gap-1 px-2 text-xs touch:min-h-11 [&_svg:not([class*='size-'])]:size-3",
        sm: "min-h-7 gap-1 px-2 touch:min-h-11 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "min-h-9 px-4 py-1 touch:min-h-11",
        icon: "size-8 touch:size-11",
        "icon-xs": "size-6 touch:size-11 [&_svg:not([class*='size-'])]:size-3.5",
        "icon-sm": "size-7 touch:size-11 [&_svg:not([class*='size-'])]:size-3.5",
        "icon-lg": "size-9 touch:size-11",
      },
    },
    compoundVariants: [
      { variant: "ghost", size: "default", className: "px-2" },
      // As part of a text. Alone, it is as high as a finger needs.
      { variant: "link", size: "default", className: "min-h-0 p-0" },
    ],
    defaultVariants: { variant: "default", size: "default" },
  },
);

export function Button({ className, variant, size, ...props }: ComponentProps<typeof ButtonPrimitive> & VariantProps<typeof buttonVariants>) {
  return <ButtonPrimitive className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}
