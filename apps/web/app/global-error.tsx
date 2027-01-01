"use client";

import "@anvil/ui/styles.css";
import { useSyncExternalStore } from "react";
import { THEME } from "@/lib/theme";
import ErrorPage from "./error";

const never = () => () => {};
const chosenTheme = () => THEME.exec(document.cookie)?.[1];

// When not even the root layout works, so trying again loads everything from the start. What fails before any page is
// drawn gets pages/500.tsx.
export default function GlobalError() {
  const theme = useSyncExternalStore(never, chosenTheme, () => undefined);
  return (
    <html lang="en" data-theme={theme}>
      <body>
        <title>anvil</title>
        <ErrorPage retry={() => location.reload()} />
      </body>
    </html>
  );
}
