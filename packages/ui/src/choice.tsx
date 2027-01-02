"use client";

import { ChevronDown, type LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "./components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./components/ui/dropdown-menu";
import { cn } from "./lib/utils";

export type Option = { value: string; label: string; note?: ReactNode };

type ChoiceProps = {
  label: string;
  options: Option[];
  value?: string;
  onChange?: (value: string) => void;
  // The name of the value in a form.
  name?: string;
  // Replaces the chosen option on the button.
  trigger?: ReactNode;
  className?: string;
  // More to do at the end of the menu.
  action?: { label: string; icon: LucideIcon; onSelect: () => void };
};

export function Choice({ label, options, value, onChange, name, trigger, className, action }: ChoiceProps) {
  const [own, setOwn] = useState(options[0]?.value ?? "");
  const current = value ?? own;
  const chosen = options.find((option) => option.value === current);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant={name ? "secondary" : "ghost"} aria-label={`${label}: ${chosen?.label ?? "none"}`} className={cn("min-w-0 shrink", className)} />}>
        {trigger ?? <span className="truncate">{chosen?.label}</span>}
        <ChevronDown aria-hidden className={cn("size-3", name && "ml-auto")} />
      </DropdownMenuTrigger>
      {name && <input type="hidden" name={name} value={current} />}
      <DropdownMenuContent>
        <DropdownMenuRadioGroup
          value={current}
          onValueChange={(next) => {
            setOwn(next);
            onChange?.(next);
          }}
        >
          {options.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value} label={option.label} closeOnSelect>
              <span className="min-w-0 wrap-anywhere">{option.label}</span>
              {option.note && <span className="ml-auto pl-4 text-xs text-muted-foreground">{option.note}</span>}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {action && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => action.onSelect()}>
              <action.icon aria-hidden />
              {action.label}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
