"use client";

import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@anvil/ui/components/ui/dialog";
import { useEffect } from "react";
import { composer, writeIn } from "./drafts";
import { useGoing } from "./going";

// The one list of what a key does. "Mod" is Cmd on a Mac and Ctrl elsewhere.
const groups: { name: string; items: { keys: string[]; does: string }[] }[] = [
  {
    name: "Anywhere",
    items: [
      { keys: ["N"], does: "New thread" },
      { keys: ["/"], does: "Go to the composer" },
      { keys: ["Mod K"], does: "Go to a thread, project or page" },
      { keys: ["Mod B"], does: "Show or hide the sidebar" },
      { keys: ["?"], does: "All shortcuts" },
      { keys: ["Esc"], does: "Close what is open" },
    ],
  },
  {
    name: "While you write",
    items: [
      { keys: ["Enter", "Mod Enter"], does: "Send" },
      { keys: ["Shift Enter"], does: "New line" },
      { keys: ["Mod S"], does: "Put the text away. In an empty composer, bring it back" },
      { keys: ["Up", "Down"], does: "In an empty composer, what you sent in that thread" },
    ],
  },
];

// Whoever writes, chooses in a menu or uses the desktop of a machine means the letter.
const TAKES_LETTERS = "input, textarea, select, canvas, [contenteditable=true], [role=dialog], [role=alertdialog], [role=menu], [role=listbox]";

export function Shortcuts({ mac }: { mac: boolean }) {
  const { path, layer, file, go, show, hide } = useGoing();

  useEffect(() => {
    const listen = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      if (layer || file || (event.target instanceof Element && event.target.closest(TAKES_LETTERS))) return;
      const key = event.key.toLowerCase();
      if (key !== "n" && key !== "/" && key !== "?") return;
      event.preventDefault();
      if (key === "?") return show("shortcuts");
      if (key === "n" && path !== "/threads") return go("/threads");
      writeIn(composer);
    };
    addEventListener("keydown", listen);
    return () => removeEventListener("keydown", listen);
  }, [path, layer, file, go, show]);

  return (
    <Dialog open={layer === "shortcuts"} onOpenChange={(open) => (open ? show("shortcuts") : hide())}>
      <DialogContent>
        <DialogTitle>Keyboard shortcuts</DialogTitle>
        <DialogDescription>Single letters do nothing while you write.</DialogDescription>
        {groups.map(({ name, items }) => (
          <section key={name} aria-label={name} className="grid gap-1">
            <h3 className="text-sm text-muted-foreground">{name}</h3>
            <dl className="divide-y text-sm">
              {items.map(({ keys, does }) => (
                <div key={does} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 py-2">
                  <dt className="order-last flex flex-wrap justify-end gap-1">
                    {keys.map((key) => (
                      <kbd key={key} className="rounded-md bg-muted px-2 py-0.5 text-xs">
                        {key.replace("Mod", mac ? "Cmd" : "Ctrl")}
                      </kbd>
                    ))}
                  </dt>
                  <dd>{does}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </DialogContent>
    </Dialog>
  );
}
