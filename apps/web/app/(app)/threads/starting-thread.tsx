import { ChatFoot, ChatPage } from "@anvil/ui/chat-page";
import { MessageList } from "@anvil/ui/message-list";
import { Clock } from "lucide-react";
import { shortTitle } from "@/lib/threads/title";
import { outgoing, ThreadComposer, type Written } from "./thread-composer";

export type Started = Written & { projectName: string };

const nothing = async () => ({});

// A thread looks like itself from the moment it is sent: before it has an address, and until it was read for the first time.
export function StartingThread({ started }: { started: Started }) {
  return (
    <ChatPage
      title={shortTitle(started.message.slice(0, 80))}
      about={
        <>
          <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
            <Clock aria-hidden className="size-3.5" />
            Starting
          </span>
          {started.projectName}
        </>
      }
    >
      <MessageList assistant="Claude" waiting="Starting the thread" status="submitted" messages={[outgoing("sent", started)]} />
      <ChatFoot>
        <ThreadComposer place="starting" disabled label="Starting the thread" model={started.model} onSend={nothing} />
      </ChatFoot>
    </ChatPage>
  );
}
