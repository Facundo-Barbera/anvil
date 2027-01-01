import "server-only";
import { call, row } from "./database/client";
import { sql } from "./database/sql";
import { templateKey, templateResultKey, type Environment, type EnvironmentBuild, type Template, type WantedTemplate } from "@anvil/protocol";
import type { AwsAccess } from "./router/aws";
import { presigner } from "./router/presign";

const LINK_SECONDS = 3600;

// The environments of projects: their templates in S3, and what the database knows about their images.
export function environmentStore(access: AwsAccess, bucket: string) {
  const signing = presigner(access, bucket);
  const link = async (method: "GET" | "PUT", key: string) => (await signing()).sign({ method, key, seconds: LINK_SECONDS });
  const url = (key: string) => link("GET", templateKey(key));

  return {
    url,

    // Where the machine that makes the container of a dev server says how it went.
    containerResultUrl: (key = "standard") => link("PUT", templateResultKey(`container-${key}`)),

    async keep(key: string, template: Template) {
      const response = await fetch(await link("PUT", templateKey(key)), {
        method: "PUT",
        body: JSON.stringify(template),
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) throw new Error(`The template could not be stored: ${response.status}`);
    },

    // A thread that goes on with what the file said before gets no image, because that would replace the one of now.
    async wanted(template: NonNullable<Environment["template"]>): Promise<WantedTemplate> {
      const known = await row<{ key: string }>("Loading the environment", sql`select key from environments where repository = ${template.repository}`);
      return {
        ...template,
        url: await url(template.key),
        resultUrl: await link("PUT", templateResultKey(template.key)),
        build: known?.key === template.key,
      };
    },
  };
}

export type EnvironmentStore = ReturnType<typeof environmentStore>;

export const recordBuild = (build: EnvironmentBuild, threadId: string | null = null) =>
  call<void>("record_environment_build", { p_build: build, p_thread_id: threadId }, "Recording the build");

export const unusedEnvironments = (repositories: string[]) =>
  call<string[]>("unused_environments", { p_repositories: repositories }, "Looking for unused environments");

export type ProjectEnvironment = {
  repository: string;
  read_at: string;
  // Of its last image. Null when no machine has started one.
  state: EnvironmentBuild["state"] | null;
  log: string | null;
  started_at: string | null;
  ended_at: string | null;
};

export const environmentsOf = (ownerId: string) => call<ProjectEnvironment[]>("environments_of", { p_owner: ownerId }, "Loading the environments");
