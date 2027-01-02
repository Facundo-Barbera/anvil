export const looks = {
  graph: { title: "Graph", words: "The graph with small nodes, each stage once as a stack of its rounds" },
  loop: { title: "Loop", words: "The graph with what repeats in a frame, one round at a time" },
  rounds: { title: "Rounds", words: "A row for each stage, a column for each round" },
  timeline: { title: "Timeline", words: "A row for each stage, on one axis of time" },
  chapters: { title: "Chapters", words: "The last round open, and a line for each one before it" },
} as const;

export type Look = keyof typeof looks;
export const isLook = (name: string): name is Look => Object.hasOwn(looks, name);

// Real flows of the test account, and moments of them worth looking at.
export const examples = {
  long: { title: "5 rounds", moments: { "2 min": "2027-01-01T08:08:00Z", "6 min": "2027-01-01T08:12:30Z" } },
  ci: { title: "CI failed once", moments: { "3 min": "2027-01-01T00:03:30Z", "5 min": "2027-01-01T00:05:20Z" } },
  failed: { title: "Ended without a key", moments: { "2 min": "2027-01-01T20:21:50Z" } },
} as const;

export type Example = keyof typeof examples;
export const isExample = (name: string): name is Example => Object.hasOwn(examples, name);
