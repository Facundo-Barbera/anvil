"use client";

import { Button } from "@anvil/ui/components/ui/button";
import { Check } from "lucide-react";
import { useState } from "react";

const themes = { system: "Same as this device", dark: "Dark", light: "Light" };

// app/layout.tsx reads the cookie before the first picture.
function apply(theme: string) {
  const age = theme === "system" ? 0 : 31_536_000;
  document.cookie = `theme=${theme}; path=/; max-age=${age}; samesite=lax; secure`;
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}

export function Theme({ saved }: { saved: string }) {
  const [current, setCurrent] = useState(() => (typeof document === "undefined" ? saved : (document.documentElement.dataset.theme ?? "system")));
  return (
    <div className="flex flex-wrap gap-1">
      {Object.entries(themes).map(([id, name]) => (
        <Button
          key={id}
          aria-pressed={id === current}
          variant={id === current ? "secondary" : "ghost"}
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
