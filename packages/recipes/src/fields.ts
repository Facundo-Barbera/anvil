import type { InputMeta } from "./engine.js";

// The inputs that several recipes take, as a person reads them.
export const model = { title: "Model", words: { sonnet: "Sonnet, for simple work", opus: "Opus, for complex work" } } satisfies InputMeta;

export const base = {
  title: "Branch it goes to",
  description: "Branch the pull request goes to: the default branch if not given",
  example: "The default branch",
} satisfies InputMeta;

export const pullRequestTitle = { title: "Title of the pull request" } satisfies InputMeta;
