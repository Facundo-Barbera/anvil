import type { Setup } from "./worker.js";

// What .anvil/environment.yml says about the machine of a thread. The thread keeps it. Null is a file without one.
export interface Environment {
  template: { key: string; repository: string } | null;
  services: Setup[];
  install: string | null;
  // Names only.
  secrets: string[];
  // cpu is how many a dev server on Fargate gets, with 4 GB of memory each.
  dev: { run: string; port: number; ready: string | null; on: "machine" | "fargate"; cpu: 1 | 2 | 4 } | null;
}

// What scripts/apply-environment.sh of the worker reads. It is the same on the machine of a thread and on the one that
// builds an image. setup is one of the files, which are in base64.
export interface Template {
  packages: string[];
  tools: string[];
  setup: string | null;
  files: Record<string, string>;
}

// The key is the hash of the template, so what is stored under it never changes.
export const templateKey = (key: string) => `environments/${key}.json`;

// What the machine that built an image from it says at its end.
export const templateResultKey = (key: string) => `environments/${key}.result.json`;

export type TemplateResult = { ok: boolean; log: string };

// The template of a new machine. With build, a machine that builds an image from it starts too if there is no image yet.
export type WantedTemplate = NonNullable<Environment["template"]> & { url: string; resultUrl: string; build: boolean };

export interface EnvironmentBuild {
  // The machine that builds the image.
  id: string;
  key: string;
  repository: string;
  state: "building" | "ready" | "failed";
  log: string | null;
  started_at: string;
}
