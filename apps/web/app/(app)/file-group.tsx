"use client";

import { Viewer, type ReadFile, type ViewerFile } from "@anvil/ui/viewer";
import type { ReactNode } from "react";
import { useGoing } from "./going";
import { fileSize } from "./threads/format";

// Asks where the file is stored, and not anvil. The browser may have kept an answer for a picture or a tab that does not
// say who can read it, so that one is not used.
const readFile: ReadFile = async (url, { most, signal }) => {
  const response = await fetch(url, { cache: "no-store", signal, headers: most ? { Range: `bytes=0-${most - 1}` } : {} });
  if (!response.ok) throw new Error(`The file was not read: ${response.status}`);
  return response.arrayBuffer();
};

type FileGroupProps = {
  // Tells the files of one place from the same ones in another.
  name: string;
  files: ViewerFile[];
  renew: () => Promise<void>;
  children: ReactNode;
};

// Files that belong together and open in the viewer, over the page. Back closes it.
export function FileGroup({ name, files, renew, children }: FileGroupProps) {
  const { file, view } = useGoing();
  const prefix = `${name}/`;
  return (
    <Viewer
      files={files}
      shown={file?.startsWith(prefix) ? file.slice(prefix.length) : null}
      onShow={(id) => view(id && prefix + id)}
      renew={renew}
      read={readFile}
      sizeOf={fileSize}
    >
      {children}
    </Viewer>
  );
}
