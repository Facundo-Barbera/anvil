"use client";

import { agentNames, type FailureCode, type StoredSetup } from "@anvil/protocol";
import { Button } from "@anvil/ui/button";
import { ChatPage } from "@anvil/ui/chat-page";
import { Field, Textarea } from "@anvil/ui/field";
import { MessageList } from "@anvil/ui/message-list";
import { Notice } from "@anvil/ui/notice";
import { usePhone } from "@anvil/ui/phone";
import type { ViewerFile } from "@anvil/ui/viewer";
import { Ban, Bot, FileCheck, GitPullRequest, Pencil, RotateCcw, UserRound } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ThreadDetail } from "@/lib/delegation/sources";
import { setupOfThread } from "@/lib/setup";
import { ActionDialog, type ActionResult } from "../../action-dialog";
import { setDetails, useSidebarState } from "../../sidebar-state";
import { modelInWords } from "../../agent-choice";
import { errand } from "../../ask";
import { Elapsed } from "../../elapsed";
import { useDraft } from "../../drafts";
import { FileGroup } from "../../file-group";
import { useGoing } from "../../going";
import { useLook } from "../../look";
import { useLooking } from "../../news";
import { Stale } from "../../stale";
import { useThreads, type Change } from "../../thread-store";
import { duration } from "../format";
import { until } from "../place";
import { PlaceLabel, StateLabel } from "../state-label";
import { SettleButton, ThreadMenu } from "../thread-menu";
import { When } from "../when";
import { ChooseAccount } from "./claude-account";
import { Conversation } from "./conversation";
import { Details, Files, Losses } from "./facts";
import { History } from "./history";
import type { ThreadView } from "./load";
import { MissingThread } from "./missing";

// What it cost so far grows without any other change.
const COST_MS = 60_000;

// Who does the work, and with what.
function AgentLabel({ thread, models }: { thread: ThreadDetail; models: ThreadView["models"] }) {
  const { agent, claude } = thread;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <Bot aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate">
        {agentNames[agent]}, {modelInWords(thread, models)}
        {claude && `, ${claude.name}`}
      </span>
    </span>
  );
}

function PullRequest({ url }: { url?: string | null }) {
  if (!url) return null;
  return (
    <Button asChild aria-label="Open pull request" className="touch:min-w-11">
      <a href={url}>
        <GitPullRequest aria-hidden />
        <span className="phone:hidden">Open pull request</span>
      </a>
    </Button>
  );
}

function Cancel({ state, onCancel }: { state: ThreadDetail["state"]; onCancel: (form: FormData) => void }) {
  if (!["queued", "running", "waiting"].includes(state)) return null;
  return (
    <div>
      <ActionDialog
        trigger="Cancel thread"
        icon={<Ban aria-hidden />}
        title="Cancel this thread?"
        description="The work stops. A canceled thread cannot be continued."
        cancel="Keep thread"
        action={async (form) => {
          onCancel(form);
          return {};
        }}
      >
        <Field label="Reason" note="optional">
          <Textarea name="reason" />
        </Field>
      </ActionDialog>
    </div>
  );
}

const reasonsOf = (agent: string): Record<FailureCode, string> => ({
  boot_failed: "The machine could not start the work",
  machine_lost: "The machine was lost 3 times",
  agent_error: `${agent} stopped before the work was done`,
  step_failed: "A step of the project failed",
  stopped_by_owner: "You stopped this thread",
  rate_limited: `${agent} reached its usage limit`,
  session_failed: `${agent} refused the session of its account`,
  no_claude_account: `This thread has no ${agent} account`,
  workflow_invalid: "The project's workflow file has a mistake",
  access_unavailable: "The repository could not be opened",
  delivery_conflict: "Not delivered: conflict",
});

type NoticesProps = { thread: ThreadDetail; accounts: ThreadView["accounts"] };

// The account of the last turn cannot work: which one it is, and what to do about it.
function AccountFailure({ thread, accounts }: NoticesProps) {
  const { code, account, detail, resetsAt } = thread.failure!;
  const limited = code === "rate_limited";
  // Somebody may have chosen another account since, or stored a new token.
  const { agent, claude } = thread;
  const name = agentNames[agent];
  const solved = claude !== null && (claude.name !== account || claude.state === "connected");
  return (
    <Notice kind="error" title={limited ? `The ${name} account ${account} ${solved ? "was" : "is"} out of limit` : agent === "claude" ? `The session of the Claude account ${account} failed` : `The key of the ${name} account ${account} was refused`}>
      {detail && <p>{name} said: {detail}</p>}
      {solved ? (
        <p>{claude.name === account ? `${account} is connected again.` : `This thread now uses ${claude.name}.`} Write a message to continue it.</p>
      ) : limited ? (
        <p>
          It can work again {resetsAt ? `from ${until(resetsAt)}` : "later"}. A message you send before waits until then.
          {accounts.length > 1 && " To go on now, choose another account and write a message."}
        </p>
      ) : (
        <p>
          Store a new {agent === "claude" ? "token" : "key"} for {account}{accounts.length > 1 && ", or choose another account"}. Then write a message to continue. What was done is kept.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <ChooseAccount thread={thread} accounts={accounts} />
        <Button asChild>
          <Link href={`/settings/${agent}`}>
            <UserRound aria-hidden />
            {name} accounts
          </Link>
        </Button>
      </div>
    </Notice>
  );
}

function Notices({ thread, accounts }: NoticesProps) {
  const { id, agent, waitingFor, latestPlan, silentMs, longTask, turns, failure, noRoom, outOfLimit } = thread;
  const turn = turns.at(-1);
  return (
    <>
      {outOfLimit && (
        <Notice kind="warning" title={`Waiting: the ${agentNames[agent]} account ${outOfLimit.name} is out of limit`}>
          <p>
            It can work again from {until(outOfLimit.until)}, and this thread starts by itself then.
            {accounts.length > 1 && " Choose another account to start it now."}
          </p>
          <ChooseAccount thread={thread} accounts={accounts} />
        </Notice>
      )}
      {waitingFor === "approval" && (
        <Notice kind="warning" title={`Plan version ${latestPlan} waits for your approval`}>
          <p>The work goes on when you approve it. If you ask for changes, {agentNames[agent]} writes a new version.</p>
          <Button asChild variant="primary">
            <Link href={`/plans/${id}`}>
              <FileCheck aria-hidden />
              Review plan
            </Link>
          </Button>
        </Notice>
      )}
      {noRoom && (
        <Notice kind="info" title="Waiting for room in AWS">
          <p>
            {noRoom.reason}, since <When at={noRoom.since} />.
          </p>
          <p>anvil tries every minute, and the work starts by itself when there is room. This is not a failed start.</p>
        </Notice>
      )}
      {silentMs !== null && (
        <Notice kind="warning" title={`The machine last answered ${duration(silentMs)} ago`}>
          <p>After 10 minutes of silence it starts again and continues the work, twice at most.</p>
        </Notice>
      )}
      {longTask && turn?.ms === null && (
        <Notice kind="info" title={<>This task has been running for <Elapsed from={turn.startedAt} /></>}>
          <p>It keeps going by itself.</p>
        </Notice>
      )}
      {failure?.account && <AccountFailure thread={thread} accounts={accounts} />}
      {failure && !failure.account && (
        <Notice
          kind={failure.code === "stopped_by_owner" ? "info" : "error"}
          title={reasonsOf(agentNames[agent])[failure.code as FailureCode] ?? "The work stopped before it was done"}
        >
          {failure.code !== "stopped_by_owner" && <p>{failure.message}</p>}
          {failure.code === "no_claude_account" ? (
            <Link href={`/settings/${agent}`} className="target">{agentNames[agent]} accounts</Link>
          ) : (
            <p>The thread is kept. Continue it with a new message and its machine starts again.</p>
          )}
        </Notice>
      )}
    </>
  );
}

// Every file of a thread once: what was attached, in the order of the messages, and then what the agent kept.
function filesOf({ messages, sent, files }: ThreadView) {
  const attached = [...messages, ...sent].flatMap(({ parts }) => parts.flatMap((part) => (part.type === "data-file" && part.id ? [part.data as ViewerFile] : [])));
  return [...new Map([...attached, ...files].map((file) => [file.id, file])).values()];
}

export function ThreadScreen({ id }: { id: string }) {
  const { threads, views, stale, refused, load, act, see } = useThreads();
  const { go, layer, show, hide } = useGoing();
  const [, setNew] = useDraft("new");
  const phone = usePhone();
  const { details = false } = useSidebarState();
  const [error, setError] = useState<string>();
  const view = views[id];
  const summary = threads.find((thread) => thread.id === id);
  const state = view?.thread.state ?? summary?.state;
  const working = state === "queued" || state === "running";
  const files = useMemo(() => (view ? filesOf(view) : []), [view]);
  const renew = useCallback(() => load(id), [id, load]);

  const looking = useLooking();
  const unread = view?.thread.unread ? view.thread.version : null;

  // The look at the turn hears of each step at once, and the thread is only loaded again when the start is over.
  const [heard, setHeard] = useState<{ id: string; setup: StoredSetup }>();
  const setup = useMemo(() => {
    if (!view) return null;
    const loaded = view.thread.setup;
    const live = heard?.id === id ? heard.setup : null;
    const isNewer = live && (!loaded || live.version > loaded.version || (live.version === loaded.version && live.attempt >= loaded.attempt && !loaded.endedAt));
    return setupOfThread({ ...view.thread, setup: isNewer ? live : loaded });
  }, [view, heard, id]);
  const hearSetup = useCallback((next: StoredSetup) => setHeard({ id, setup: next }), [id]);

  const missing = view === undefined || (view !== null && summary !== undefined && view.thread.updatedAt < summary.updatedAt);
  useEffect(() => {
    if (missing) void load(id);
  }, [id, missing, load]);
  useEffect(() => {
    if (looking && unread !== null) see(id, unread);
  }, [id, looking, unread, see]);
  useLook({
    ask: () => ({ thread: id }),
    hear: (look, asked) => {
      if (look && asked.marks && asked.thread === id && (view === undefined || (look.view ?? null) !== (view?.mark ?? null))) void load(id);
    },
  });
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => {
      if (!document.hidden) void load(id);
    }, COST_MS);
    return () => clearInterval(timer);
  }, [id, working, load]);

  // Shows the result at once, and what really happened when anvil answers.
  const run = (change: Change, work: () => Promise<ActionResult>) => {
    setError(undefined);
    void act(id, { silentMs: null, noRoom: null, outOfLimit: null, ...change }, work).then((result) => setError(result.error));
  };

  if (view === null && !summary) {
    return (
      <>
        <title>anvil</title>
        <MissingThread />
      </>
    );
  }
  // The list can hear of a change before the thread is loaded again, and the bar shows it at once.
  const known = missing ? summary : (view?.thread ?? summary);
  // The list knows first where a thread went by itself.
  const listed = summary ?? known;
  return (
    <FileGroup name="thread" files={files} renew={renew}>
      <ChatPage
        title={known?.title ?? "Thread"}
        about={
          known ? (
            <>
              <StateLabel thread={known} />
              <PlaceLabel thread={listed ?? known} />
              <span className="truncate">
                {known.projectName ?? "No project"}
                {known.createdByName !== "you" && `, by ${known.createdByName}`}
              </span>
              {view && <AgentLabel thread={view.thread} models={view.models} />}
            </>
          ) : (
            "Opening"
          )
        }
        actions={
          <>
            <PullRequest url={view?.thread.pushed?.pull_request_url} />
            {listed && <SettleButton thread={listed} className="phone:hidden" words />}
            {listed && <ThreadMenu thread={listed} className="short:hidden" />}
          </>
        }
        // On a phone they fill the screen, so they open only when asked for, and Back closes them.
        open={phone ? layer === "details" : details}
        onOpenChange={phone ? (open) => (open ? show("details") : hide()) : setDetails}
        details={
          view ? (
            <>
              <Details thread={view.thread} cost={view.cost} pace={view.pace} accounts={view.accounts} models={view.models} />
              <Losses losses={view.thread.losses} />
              <Files files={view.files} />
              <History thread={view.thread} setup={setup} pushes={view.pushes} />
              <Cancel
                state={view.thread.state}
                onCancel={(form) => run({ state: "canceled", waitingFor: null }, errand(id, { action: "cancel", reason: String(form.get("reason") ?? "") }))}
              />
            </>
          ) : (
            <p className="text-sm text-muted-foreground">Opening</p>
          )
        }
      >
        <title>{known ? `${known.title} - anvil` : "anvil"}</title>
        {view ? (
          <Conversation
            view={view}
            setup={setup}
            onSetup={hearSetup}
            error={error}
            onStop={() =>
              run({ state: "failed", stopped: true, failure: { code: "stopped_by_owner", message: "You stopped the machine" } }, errand(id, { action: "stop" }))
            }
          >
            {refused[id] && (
              <Notice kind="error" title={`The thread did not start. ${refused[id].error}`}>
                <p>Nothing you wrote is lost.</p>
                <div className="flex flex-wrap gap-2">
                  <Button variant="primary" onClick={refused[id].again}>
                    <RotateCcw aria-hidden />
                    Try again
                  </Button>
                  <Button
                    onClick={() => {
                      const written = refused[id].takeBack();
                      setNew((text) => [written, text].filter(Boolean).join("\n\n"));
                      go("/threads");
                    }}
                  >
                    <Pencil aria-hidden />
                    Change it first
                  </Button>
                </div>
              </Notice>
            )}
            <Notices thread={view.thread} accounts={view.accounts} />
          </Conversation>
        ) : stale[id] ? (
          <div className="mx-auto w-full max-w-184 p-4">
            <Stale empty onRetry={() => void load(id, true)} />
          </div>
        ) : (
          <MessageList assistant="The agent" waiting="Opening the conversation" messages={[]} status="submitted" />
        )}
      </ChatPage>
    </FileGroup>
  );
}
