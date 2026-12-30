"use client";

import { Button } from "@anvil/ui/button";
import { Check } from "lucide-react";
import { useState } from "react";

const themes = { system: "Same as this device", dark: "Dark", light: "Light" };

// The server only reads the cookie, to draw the first page in the right colors.
function apply(theme: string) {
  const age = theme === "system" ? 0 : 31_536_000;
  document.cookie = `theme=${theme}; path=/; max-age=${age}; samesite=lax; secure`;
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}

export function Theme({ saved }: { saved: string }) {
  const [current, setCurrent] = useState(() => (typeof document === "undefined" ? saved : (document.documentElement.dataset.theme ?? "system")));
  return (
    <div className="flex flex-wrap gap-2">
      {Object.entries(themes).map(([id, name]) => (
        <Button
          key={id}
          aria-pressed={id === current}
          variant={id === current ? "default" : "outline"}
          onClick={() => {
            apply(id);
            setCurrent(id);
          }}
        >
          {id === current && <Check aria-hidden />}
          {name}
        </Button>
      ))}
    </div>
  );
}
