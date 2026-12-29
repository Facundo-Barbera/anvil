"use client";

import { Icon } from "./icons";
import { Notice } from "./notice";

export default function ErrorPage({ retry }: { retry: () => void }) {
  return (
    <>
      <h1>Something went wrong</h1>
      <div className="stack">
        <Notice kind="error">This page could not be loaded.</Notice>
        <button type="button" onClick={retry}>
          <Icon name="retry" />
          Try again
        </button>
      </div>
    </>
  );
}
