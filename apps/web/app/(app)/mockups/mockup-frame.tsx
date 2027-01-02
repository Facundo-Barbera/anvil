"use client";

import { useEffect, useRef, useState } from "react";
import { views, type View } from "./views";

type Props = {
  src: string;
  title: string;
  view: View;
  // Only a picture of it, in a list.
  still?: boolean;
};

// A mockup at the size of a screen, made smaller where there is less room. Without allow-same-origin its scripts run in an origin
// of their own, which has no cookies of anvil and no way into this page. Its answer says the same, see mockups/files.ts of the server.
export function MockupFrame({ src: given, title, view, still = false }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(0);
  // Each look at the page signs another address, and a new one would start the mockup again.
  const [src] = useState(given);
  useEffect(() => {
    const watch = new ResizeObserver(([entry]) => setRoom(entry!.contentRect.width));
    watch.observe(box.current!);
    return () => watch.disconnect();
  }, []);
  const { width, height } = views[view];
  const scale = Math.min(1, room / width);
  return (
    <div ref={box} className="w-full">
      <div className="mx-auto overflow-clip rounded-md border bg-card" style={room ? { width: width * scale, height: height * scale } : { aspectRatio: `${width} / ${height}` }}>
        {room > 0 && (
          <iframe
            src={src}
            title={title}
            sandbox="allow-scripts allow-forms"
            referrerPolicy="no-referrer"
            loading={still ? "lazy" : "eager"}
            inert={still}
            className="origin-top-left border-0"
            style={{ width, height, transform: `scale(${scale})`, colorScheme: "light", background: "Canvas" }}
          />
        )}
      </div>
    </div>
  );
}
