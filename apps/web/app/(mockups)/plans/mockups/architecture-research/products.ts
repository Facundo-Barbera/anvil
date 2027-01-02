// What each product does, from its own documentation, its changelog or its code, read on 2 January 2027.
export type Product = {
  id: string;
  name: string;
  is: string;
  calm: string;
  state: string;
  life: string;
  borrow: string;
  avoid: string;
  sources: { label: string; href: string }[];
};

export const products: Product[] = [
  {
    id: "t3-code", name: "T3 Code", is: "Coding agents, desktop and web",
    calm: "A thread settles by itself after seven idle days, or when its pull request is merged or closed. Work that goes on, or a question, keeps it from settling. Snoozed threads come back early for a question or an error.",
    state: "One word for each thread, and the first that applies wins: Pending Approval, Awaiting Input, Working, Waiting, Failed, Plan Ready, Completed. Completed only shows until you looked. After that the row has no word at all.",
    life: "A plan is a state of the thread, Plan Ready, and not a thing of its own.",
    borrow: "The order of the words, and the silence after them. A state that says nothing new is not drawn.",
    avoid: "Its states share one dot that only changes its color. anvil gives each one a shape.",
    sources: [
      { label: "Threads in the sidebar", href: "https://github.com/pingdotgg/t3code/blob/main/docs/user/thread-sidebar.md" },
      { label: "The code of the states", href: "https://github.com/pingdotgg/t3code/blob/main/apps/web/src/components/Sidebar.logic.ts" },
    ],
  },
  {
    id: "grok-build", name: "Grok Build", is: "Coding agents, terminal",
    calm: "The dashboard keeps the 8 newest idle agents and folds the rest into “N more”. Sessions of other processes start folded. Subagents are not listed, because their parent already shows that something works.",
    state: "Counts at the top, such as 2 awaiting, 1 working, 1 idle. Rows go from Needs input to Working, Idle, Inactive, Completed and Failed, and each has a line about what it does this moment.",
    life: "Sessions group by state or, with one key, by directory. Plan mode is part of a session.",
    borrow: "The line that says what happens now, the peek beside the list with a reply in it, and the switch between state and project.",
    avoid: "Needs input, Completed, Failed and Blocked are the same filled circle in four colors. And failed work comes last.",
    sources: [{ label: "Agent Dashboard", href: "https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/23-dashboard.md" }],
  },
  {
    id: "linear", name: "Linear", is: "Issues and agents",
    calm: "The inbox has a Priority tab for what needs attention first. Snooze hides a notification until a time that you choose.",
    state: "A session of an agent is pending, active, awaitingInput, error, complete or stale. Linear takes it from the last thing that the agent did, so nobody sets it by hand.",
    life: "The issue stays the same thing from the idea to the end, and sessions of agents hang on it.",
    borrow: "One thing with one address for its whole life, and a state that follows from what happened.",
    avoid: "A single awaitingInput for a question and for finished work to review. One team reported that the two blur. anvil says which of the two it needs.",
    sources: [
      { label: "Agent sessions", href: "https://linear.app/developers/agent-interaction" },
      { label: "Inbox", href: "https://linear.app/docs/inbox" },
      { label: "The report", href: "https://github.com/patinaproject/factory/issues/479" },
    ],
  },
  {
    id: "cursor", name: "Cursor Agents", is: "Coding agents, editor and cloud",
    calm: "Repositories stay where you put them: activity does not move them. On the web, older agents fall into Today, Last 7 days and Older.",
    state: "Grouped by status, Needs Attention holds approvals, questions, plans, and finished work that nobody read, from every workspace.",
    life: "An agent is the unit. Its plan and its pull request are states of it.",
    borrow: "One group for all that needs a person, across every project. It is the first thing of the hybrid.",
    avoid: "Archived as a filter that hides the active ones, which people asked to undo. And “complete” on an agent whose plan still waited, as one of them saw.",
    sources: [
      { label: "Needs Attention", href: "https://forum.cursor.com/t/agents-approval-window/170388" },
      { label: "Order of the sidebar", href: "https://forum.cursor.com/t/orderby-last-update-in-agent-mode-is-not-working/166342" },
      { label: "Archived as a filter", href: "https://forum.cursor.com/t/regression-glass-agents-moved-archived-into-status-filter-cant-view-archived-active-together/162995" },
      { label: "Release notes", href: "https://cursor.com/docs/release-notes/cloud-agents" },
    ],
  },
  {
    id: "devin", name: "Devin", is: "Coding agents, cloud",
    calm: "“Mark done” took the place of Archive. It moves a session to a Done folder while it goes on, and a message brings it back.",
    state: "The state has the first place of each row, and the badges of the pull request the last one. A quiet “Finished” tells what ended from what only rests between two turns.",
    life: "A session holds its child sessions, which unfold under it.",
    borrow: "The state always in the same first place, and the difference between finished and resting.",
    avoid: "In its API a session that waits for you is “running”, and only a second field says that it waits. Waiting has to be a state of its own.",
    sources: [
      { label: "Release notes", href: "https://docs.devin.ai/release-notes/overview" },
      { label: "States in the API", href: "https://docs.devin.ai/api-reference/v3/sessions/get-enterprise-session" },
    ],
  },
  {
    id: "conductor", name: "Conductor", is: "Coding agents in worktrees, Mac",
    calm: "Archiving is apart from the status, keeps work that was not committed, and the History tab brings it back.",
    state: "Backlog, In progress, In review and Done, as groups of the sidebar.",
    life: "A workspace goes through the four groups, by hand or moved by an agent.",
    borrow: "Putting away that loses nothing, and one clear place to bring it back from.",
    avoid: "A status that somebody has to drag. It says what a person planned, and not what runs, waits or broke.",
    sources: [
      { label: "Workspace status", href: "https://www.conductor.build/changelog/0.35.0-workspace-status" },
      { label: "Better archiving", href: "https://www.conductor.build/changelog/0.33.5-better-archiving" },
      { label: "Agents that manage workspaces", href: "https://www.conductor.build/changelog/0.95.0-agents-that-manage-your-local-workspaces" },
    ],
  },
  {
    id: "warp", name: "Warp", is: "Terminal with agents",
    calm: "A row is one line with a title until you ask for more. The dot for news goes away when you look.",
    state: "A badge on the corner of the icon: in progress, done, error, cancelled, blocked. News is a mark of its own.",
    life: "A run is a pane. In its CLI, child agents that are blocked move to the front of the bar.",
    borrow: "What it is and how it stands as two marks. An icon for the kind, a second one for the state.",
    avoid: "Cancelled and blocked are the same stop icon, gray and yellow. Somebody who cannot tell them apart misses a question.",
    sources: [
      { label: "Vertical tabs", href: "https://docs.warp.dev/terminal/windows/vertical-tabs/" },
      { label: "Orchestration in the CLI", href: "https://docs.warp.dev/agents/cli/cloud-and-orchestration/" },
    ],
  },
  {
    id: "temporal", name: "Temporal UI", is: "Durable workflows",
    calm: "The compact view puts many equal activities that began together into one row with a count.",
    state: "What is pending is a line that is dashed and moves. A retry says which attempt it is and when the next one comes.",
    life: "One run, seen at several depths: compact, over time, or every event. A child workflow unfolds in place.",
    borrow: "Dashed for what is not over, and depth on demand. The track of a flow is the compact view, its rounds are the next one.",
    avoid: "Bars where green is good and red is bad. In anvil what went back has a bar at its side and an arrow.",
    sources: [
      { label: "Web UI", href: "https://docs.temporal.io/web-ui" },
      { label: "The new views", href: "https://temporal.io/blog/the-dark-magic-of-workflow-exploration" },
      { label: "Timeline", href: "https://temporal.io/blog/lets-visualize-a-workflow" },
    ],
  },
  {
    id: "n8n", name: "n8n", is: "Automations",
    calm: "Executions are a list of their own, for everything or for one workflow, and do not fill the list of workflows.",
    state: "Failed, Running, Success and Waiting, as a filter.",
    life: "A workflow has many executions. One that failed opens in the editor with the data it had.",
    borrow: "The next step stands on what failed. A failure in anvil says at which step, why, and where to go.",
    avoid: "A retry is one more entry in the list, so an old failure keeps looking like news. In these mockups a failure that a newer run resolved is quiet.",
    sources: [
      { label: "All executions", href: "https://docs.n8n.io/build/understand-workflows/understand-executions/view-all-executions" },
      { label: "Debug executions", href: "https://docs.n8n.io/build/understand-workflows/understand-executions/debug-executions" },
      { label: "What a retry does", href: "https://github.com/n8n-io/n8n-docs/pull/5493" },
    ],
  },
  {
    id: "vercel", name: "Vercel Deployments", is: "Deployments",
    calm: "Filters for branch, date, environment and status narrow one long list.",
    state: "Queued, Initializing, Building, Ready, Error, Canceled and Blocked. Ready has a second part: staged, rolling or promoted.",
    life: "A commit becomes a deployment, and being built is not the same as being live.",
    borrow: "Done and delivered are two facts. anvil already knows “Done, not pushed”, and it counts as blocked here.",
    avoid: "A history where everything weighs the same and the filters are your work.",
    sources: [
      { label: "Managing deployments", href: "https://vercel.com/docs/deployments/managing-deployments" },
      { label: "States in the API", href: "https://vercel.com/docs/rest-api/sdk/deployments/list-deployments" },
    ],
  },
  {
    id: "github-projects", name: "GitHub Projects", is: "Boards and tables",
    calm: "A built-in workflow archives items by rules, such as closed and not changed for two weeks. They keep their fields and can come back.",
    state: "Status is a field. Dragging a card to another column writes it.",
    life: "An issue and its pull request are two items, and the board shows both.",
    borrow: "The panel that slices a view by one field. It is the rail of the second proposal, with projects as the field.",
    avoid: "Columns as the only way to see a state: on a phone you see one at a time, and empty ones take the same room.",
    sources: [
      { label: "Archiving automatically", href: "https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/archiving-items-automatically" },
      { label: "Board layout", href: "https://docs.github.com/en/issues/planning-and-tracking-with-projects/customizing-views-in-your-project/customizing-the-board-layout" },
      { label: "Slice by", href: "https://github.com/orgs/community/discussions/63381" },
    ],
  },
];

// The word of each product for each of the five states of the mockups. Null where its sources name none.
export const words: { name: string; you: string | null; working: string | null; blocked: string | null; done: string | null; quiet: string | null }[] = [
  { name: "T3 Code", you: "Pending Approval, Awaiting Input, Plan Ready", working: "Working, Waiting", blocked: "Failed", done: "Completed, until seen", quiet: "No word. Settled, snoozed" },
  { name: "Grok Build", you: "Needs input", working: "Working", blocked: "Failed, Blocked", done: "Completed", quiet: "Idle, Inactive, folded" },
  { name: "Linear", you: "awaitingInput", working: "pending, active", blocked: "error, stale", done: "complete", quiet: "Snoozed" },
  { name: "Cursor Agents", you: "Needs Attention", working: "Working", blocked: null, done: "Done", quiet: "Archived" },
  { name: "Devin", you: "waiting_for_user, waiting_for_approval", working: "working", blocked: "error, suspended", done: "Finished", quiet: "Done folder" },
  { name: "Conductor", you: "In review", working: "In progress", blocked: null, done: "Done", quiet: "Archived, in History" },
  { name: "Warp", you: "Blocked", working: "In progress", blocked: "Error", done: "Done", quiet: "No dot" },
  { name: "Temporal UI", you: null, working: "Running, pending", blocked: "Failed", done: "Bar in green", quiet: null },
  { name: "n8n", you: "Waiting", working: "Running", blocked: "Failed", done: "Success", quiet: null },
  { name: "Vercel", you: "Ready, staged", working: "Queued, Building", blocked: "Error, Blocked", done: "Ready, promoted", quiet: null },
  { name: "GitHub Projects", you: null, working: "A column", blocked: null, done: "A column", quiet: "Archive" },
];

export const rules = [
  { rule: "Five states, in one order", why: "Needs you, working, blocked, finished, out of the way. Every list of every proposal goes in this order.", from: "T3 Code, Cursor" },
  { rule: "Loudness is weight, never color", why: "Filled for what needs you, a strong line for what broke, motion for what works, a plain word for what ended, and no mark for the rest.", from: "Against Grok Build and Warp" },
  { rule: "The state says what it needs", why: "Your answer or your approval, and not only “waiting”. What waits for GitHub or for room works by itself, and has an hourglass.", from: "Against Linear and Devin" },
  { rule: "One piece of work, one item", why: "A thread, its plan and the flow it became are one thing with three parts. The threads of a flow stay inside it.", from: "Linear, Grok Build" },
  { rule: "News has an end", why: "What ended well is news until you saw it, and for a flow half a day. A failure is news for three days, or until a newer run resolves it.", from: "T3 Code, against n8n" },
  { rule: "Quiet is counted, never lost", why: "All the rest is one line with a number. It opens in place, and putting something there can be undone.", from: "Conductor, GitHub Projects" },
];
