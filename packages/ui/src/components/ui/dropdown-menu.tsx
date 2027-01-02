"use client";

import * as MenuPrimitive from "@ui-sdk/react/menu";
import { Check } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { cn, pageBody } from "@anvil/ui/lib/utils";

export const DropdownMenu = MenuPrimitive.Menu;
export const DropdownMenuTrigger = MenuPrimitive.MenuTrigger;
export const DropdownMenuGroup = MenuPrimitive.MenuGroup;
export const DropdownMenuRadioGroup = MenuPrimitive.MenuRadioGroup;

const item =
  "flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-sm outline-none select-none data-disabled:cursor-default data-disabled:text-muted-foreground data-highlighted:bg-accent touch:min-h-11 [&_svg]:size-4 [&_svg]:shrink-0";

export function DropdownMenuContent({ className, align = "start", sideOffset = 4, collisionPadding = 8, ...props }: ComponentProps<typeof MenuPrimitive.MenuContent>) {
  return (
    <MenuPrimitive.MenuContent
      container={pageBody()}
      align={align}
      sideOffset={sideOffset}
      collisionPadding={collisionPadding}
      className={cn(
        "max-h-(--available-height) max-w-[calc(100vw-1rem)] min-w-(--anchor-width) overflow-y-auto rounded-lg border-0 bg-popover p-1 font-normal text-popover-foreground shadow-floating",
        className,
      )}
      {...props}
    />
  );
}

export function DropdownMenuItem({ className, ...props }: ComponentProps<typeof MenuPrimitive.MenuItem>) {
  return <MenuPrimitive.MenuItem className={cn(item, className)} {...props} />;
}

function Mark({ children }: { children?: ReactNode }) {
  return (
    <span className="size-4 shrink-0">
      {children}
      <MenuPrimitive.MenuItemIndicator>
        <Check aria-hidden />
      </MenuPrimitive.MenuItemIndicator>
    </span>
  );
}

type WithText<Props> = Omit<Props, "children"> & { children?: ReactNode };

export function DropdownMenuRadioItem({ className, children, ...props }: WithText<ComponentProps<typeof MenuPrimitive.MenuRadioItem>>) {
  return (
    <MenuPrimitive.MenuRadioItem className={cn(item, className)} {...props}>
      <Mark />
      {children}
    </MenuPrimitive.MenuRadioItem>
  );
}

export function DropdownMenuCheckboxItem({ className, children, mark, ...props }: WithText<ComponentProps<typeof MenuPrimitive.MenuCheckboxItem>> & { mark?: ReactNode }) {
  return (
    <MenuPrimitive.MenuCheckboxItem className={cn(item, className)} {...props}>
      <Mark>{mark}</Mark>
      {children}
    </MenuPrimitive.MenuCheckboxItem>
  );
}

export function DropdownMenuLabel({ className, ...props }: ComponentProps<typeof MenuPrimitive.MenuGroupLabel>) {
  return <MenuPrimitive.MenuGroupLabel className={cn("px-2 pt-2 pb-1 text-xs text-muted-foreground", className)} {...props} />;
}

export function DropdownMenuSeparator({ className, ...props }: ComponentProps<typeof MenuPrimitive.MenuSeparator>) {
  return <MenuPrimitive.MenuSeparator className={cn("mx-2 my-1 h-px bg-border", className)} {...props} />;
}
