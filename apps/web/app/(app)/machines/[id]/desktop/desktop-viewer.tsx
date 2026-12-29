"use client";

import { Button } from "@anvil/ui/button";
import { Notice } from "@anvil/ui/notice";
import type RFB from "@novnc/novnc";
import { Hand, Maximize2, MonitorOff, RotateCw, Undo2 } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { SessionChannel } from "./session-channel";

const OPENING_LIMIT = 180_000;
const ATTEMPT_LIMIT = 20_000;
const RETRY_AFTER = 5_000;
const ESCAPE_WINDOW = 800;
const HEARTBEAT = 20_000;

type Status = "opening" | "connected" | "disconnected" | "closed";
type Reply = { connection?: { url: string; token: string } | null; open?: boolean; message?: string };
type Signal = { action: "desktop"; open: boolean } | { action: "watch"; control?: "take" | "keep" | "release" };

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function send(threadId: string, signal: Signal) {
  const response = await fetch("/api/machines", {
    method: "POST",
    keepalive: true,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...signal, thread_id: threadId }),
  });
  const reply = (await response.json().catch(() => ({}))) as Reply;
  if (!response.ok) throw new Error(reply.message ?? "anvil did not answer. Try again.");
  return reply;
}

export function DesktopViewer({ threadId }: { threadId: string }) {
  const [status, setStatus] = useState<Status>("opening");
  const [problem, setProblem] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [controlling, setControlling] = useState(false);
  const [changing, setChanging] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const screen = useRef<HTMLDivElement>(null);
  const viewer = useRef<RFB | null>(null);
  const leave = useRef(() => {});
  const lastEscape = useRef(-ESCAPE_WINDOW);

  useEffect(() => {
    let left = false;
    let stopWatching = () => {};
    const disconnect = () => {
      stopWatching();
      viewer.current?.disconnect();
    };
    leave.current = () => {
      left = true;
      window.removeEventListener("pagehide", disconnect);
      disconnect();
    };
    window.addEventListener("pagehide", disconnect);

    function watch(rfb: RFB) {
      const beating = setInterval(async () => {
        if (rfb.viewOnly) return void send(threadId, { action: "watch" }).catch(() => {});
        const reply = await send(threadId, { action: "watch", control: "keep" }).catch(() => null);
        if (!reply || reply.open || rfb.viewOnly) return;
        rfb.viewOnly = true;
        rfb.blur();
        setControlling(false);
      }, HEARTBEAT);
      stopWatching = () => {
        stopWatching = () => {};
        clearInterval(beating);
        void send(threadId, { action: "watch", control: rfb.viewOnly ? undefined : "release" }).catch(() => {});
      };
    }

    async function connect() {
      const { connection } = await send(threadId, { action: "desktop", open: true });
      if (left || !connection || !screen.current) return false;
      const { default: Viewer } = await import("@novnc/novnc");
      if (left || !screen.current) return false;

      const rfb = new Viewer(screen.current, new SessionChannel(connection) as unknown as WebSocket, { shared: true });
      viewer.current = rfb;
      rfb.viewOnly = true;
      rfb.scaleViewport = true;
      rfb.background = "transparent";
      return new Promise<boolean>((resolve) => {
        let connected = false;
        const giveUp = setTimeout(() => rfb.disconnect(), ATTEMPT_LIMIT);
        rfb.addEventListener("connect", () => {
          connected = true;
          clearTimeout(giveUp);
          if (left) return;
          watch(rfb);
          setStatus("connected");
        });
        rfb.addEventListener("disconnect", () => {
          clearTimeout(giveUp);
          stopWatching();
          if (viewer.current === rfb) viewer.current = null;
          resolve(connected);
        });
      });
    }

    async function open() {
      const deadline = Date.now() + OPENING_LIMIT;
      try {
        while (!left && !(await connect())) {
          if (Date.now() > deadline) throw new Error("The desktop did not start in 3 minutes.");
          await wait(RETRY_AFTER);
        }
      } catch (error) {
        if (!left) setProblem(error instanceof Error ? error.message : "The desktop could not be opened.");
      }
      if (left) return;
      setControlling(false);
      setStatus("disconnected");
    }

    void open();
    return leave.current;
  }, [threadId, attempt]);

  async function control(next: boolean) {
    const rfb = viewer.current;
    if (!rfb) return;
    setChanging(true);
    setProblem(null);
    if (!next) {
      rfb.viewOnly = true;
      rfb.blur();
      setControlling(false);
    }
    try {
      const { open } = await send(threadId, { action: "watch", control: next ? "take" : "release" });
      if (next && !open) throw new Error("The desktop is not open anymore.");
      if (next && viewer.current !== rfb) await send(threadId, { action: "watch", control: "release" });
      else if (next) {
        rfb.viewOnly = false;
        rfb.focus({ preventScroll: true });
        setControlling(true);
      }
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "Control could not be changed.");
    }
    setChanging(false);
  }

  function releaseKeyboard(event: KeyboardEvent) {
    if (!controlling || event.key !== "Escape") return;
    if (event.timeStamp - lastEscape.current <= ESCAPE_WINDOW) {
      viewer.current?.blur();
      stage.current?.focus({ preventScroll: true });
    }
    lastEscape.current = event.timeStamp;
  }

  function reconnect() {
    setProblem(null);
    setStatus("opening");
    setAttempt((current) => current + 1);
  }

  async function close() {
    setChanging(true);
    setProblem(null);
    setControlling(false);
    leave.current();
    try {
      await send(threadId, { action: "desktop", open: false });
      setStatus("closed");
    } catch (error) {
      setStatus("disconnected");
      setProblem(error instanceof Error ? error.message : "The desktop could not be closed.");
    }
    setChanging(false);
  }

  const connected = status === "connected";
  const over = status === "disconnected" || status === "closed";

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap gap-2">
        {over ? (
          <Button variant="default" onClick={reconnect}>
            <RotateCw aria-hidden />
            Open desktop
          </Button>
        ) : (
          <>
            <Button variant="default" onClick={() => void control(!controlling)} disabled={!connected || changing}>
              {controlling ? <Undo2 aria-hidden /> : <Hand aria-hidden />}
              {controlling ? "Stop controlling" : "Take control"}
            </Button>
            <Button onClick={() => void stage.current?.requestFullscreen()} disabled={!connected}>
              <Maximize2 aria-hidden />
              Full screen
            </Button>
          </>
        )}
        {status !== "closed" && (
          <Button onClick={() => void close()} disabled={changing}>
            <MonitorOff aria-hidden />
            Close desktop
          </Button>
        )}
      </div>
      {problem && <Notice kind="error" title={problem} />}
      <p role="status">
        {status === "opening" && "Starting the desktop. The first time can take a minute."}
        {connected && !controlling && "You are watching. The agent keeps working."}
        {connected && controlling && "You have control. The agent pauses within seconds and continues when you stop controlling. Press Esc twice to free the keyboard."}
        {status === "disconnected" && "The desktop is not connected."}
        {status === "closed" && "The desktop is closed."}
      </p>
      <div
        ref={stage}
        tabIndex={-1}
        onKeyDownCapture={releaseKeyboard}
        className="aspect-[16/10] w-full overflow-hidden rounded-lg border border-input bg-card outline-none"
      >
        <div ref={screen} className="size-full" />
      </div>
    </div>
  );
}
