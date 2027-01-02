"use client";

import { ImageOff } from "lucide-react";
import { useState } from "react";
import { Button } from "./components/ui/button";
import { useViewer, type ViewerFile } from "./viewer";

type Picture = { file: ViewerFile; words: string };

// It keeps the address it began with, because each answer of anvil signs a new one and the picture would load again.
function Thumbnail({ file: { link } }: { file: ViewerFile }) {
  const { renew } = useViewer();
  const [first] = useState(link?.url);
  const [broken, setBroken] = useState<string[]>([]);
  const url = first && !broken.includes(first) ? first : link?.url;
  const look = "h-64 w-full rounded-lg bg-muted shadow-raised";
  if (!url || broken.includes(url)) {
    return (
      <span className={`${look} grid place-items-center text-muted-foreground`}>
        <ImageOff aria-hidden className="size-5" />
      </span>
    );
  }
  return (
    // A signed address is used as it is, which an image optimizer cannot do.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={url}
      alt=""
      loading="lazy"
      onError={() => {
        // The address ended. Another one is asked for once, and a picture that fails again has none to show.
        if (!broken.length) void renew();
        setBroken([...broken, url]);
      }}
      className={`${look} object-contain object-top`}
    />
  );
}

// Each picture opens in the viewer. Here only its start shows, because a page can be very long.
export function Pictures({ label, items }: { label: string; items: Picture[] }) {
  const { open } = useViewer();
  return (
    <ul aria-label={label} className="grid gap-3 *:min-w-0 desk:grid-cols-[repeat(auto-fill,minmax(16rem,1fr))]">
      {items.map(({ file, words }) => (
        <li key={file.id}>
          <Button variant="link" aria-haspopup="dialog" onClick={() => open(file.id)} className="grid w-full justify-stretch gap-1.5 text-left font-normal">
            <Thumbnail file={file} />
            {words}
          </Button>
        </li>
      ))}
    </ul>
  );
}
