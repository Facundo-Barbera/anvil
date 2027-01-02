import { looks } from "@/app/(app)/plans/mockups/looks";

type Entry = { slug: string; name: string; words: string };

export const research: Entry = { slug: "architecture-research", name: "Research", words: "How eleven other products keep a list calm and a state clear" };

// `why` is what the bar says above each proposal: what it bets on, and what that costs.
export const proposals: (Entry & { title: string; why: string })[] = [
  {
    slug: "arch-entities", name: "Entities", title: "Distinct entities", words: "A thread is a bubble, a plan is a sheet and a flow is a track",
    why: "You never ask what something is, because its shape says it. The price: one piece of work can be in three places while it grows.",
  },
  {
    slug: "arch-projects", name: "Projects", title: "Project-centric", words: "A console for each repository, and one line for those with nothing to say",
    why: "You think in repositories, so attention is counted by repository. The price: what is urgent can be two projects away.",
  },
  {
    slug: "arch-lifecycle", name: "Lifecycle", title: "Unified lifecycle sidebar", words: "One item that starts as a thread, grows into a plan and becomes a flow",
    why: "One piece of work is one line for its whole life, and shrinks when it ends. The price: what kind of thing it is takes a closer look.",
  },
  {
    slug: "arch-hybrid", name: "Hybrid", title: "Recommended hybrid", words: "What needs you first, projects for the rest, and one page for each piece of work",
    why: "One item for each piece of work, as in 3, with the shapes of 1, under the projects of 2 that have something to say. What needs you stands above all of it, and what ended leaves.",
  },
];

// Ways to read one long flow, and what the newest two took from others.
export const readings: Entry[] = [
  ...Object.entries(looks).map(([slug, { title, words }]) => ({ slug, name: title, words })),
  { slug: "graph-references", name: "Graph references", words: "How others show loops" },
];

export const GALLERY = "/plans/mockups";
export const entries = [research, ...proposals, ...readings];
