"use client";

import { useEffect } from "react";

// Lets the agent of the browser read the components of the page and use them, through WebMCP. What is inside
// data-agent-confirm is left to the person, and it never sees what is inside data-agent-hidden. A browser without
// WebMCP does not load any of it.
export function AgentBridge() {
  useEffect(() => {
    if (!("modelContext" in document)) return;
    let gone = false;
    let leave: (() => void) | undefined;
    void import("@ui-sdk/react/agent").then(({ createAgent, registerTools }) => {
      if (!gone) leave = registerTools(createAgent(), { allow: ({ confirm }) => !confirm });
    });
    return () => {
      gone = true;
      leave?.();
    };
  }, []);
  return null;
}
