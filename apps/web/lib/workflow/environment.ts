import { createHash } from "node:crypto";
import { z } from "zod";
import type { Environment, Template } from "@anvil/protocol";
import { insideRepository, readDeclaration, WorkflowError } from "./read";

export const ENVIRONMENT_FILE = ".anvil/environment.yml";

// A setup that is written in the file itself runs under this name.
const INLINE_SETUP = ".anvil/setup-of-environment.sh";
const FILES_LIMIT = 1024 * 1024;

const text = z.string().trim().min(1);
const path = z.string().refine(insideRepository, { error: "must be a path inside the repository" });

const declaration = z.strictObject({
  packages: z
    .array(z.string().regex(/^[A-Za-z0-9][\w.+-]*$/, { error: "must be the name of a package of Amazon Linux" }))
    .default([]),
  tools: z
    .record(
      z.string().regex(/^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/, { error: "must be the name of an npm package" }),
      z.string().regex(/^\d+\.\d+\.\d+(-[\w.-]+)?$/, { error: "needs an exact version, such as 2.70.0" }),
    )
    .default({}),
  // Not trimmed, because the end of a line tells a text from a path.
  setup: z.string().min(1).optional(),
  cache_on: z.array(path).default([]),
  services: z.array(z.enum(["docker", "postgres", "redis"])).default([]),
  install: text.optional(),
  secrets: z.array(z.string().regex(/^[A-Za-z_]\w*$/, { error: "must be the name of a variable" })).default([]),
  dev: z
    .strictObject({
      run: text,
      port: z.int().min(1024).max(65535),
      ready: z.string().startsWith("/").optional(),
      on: z.enum(["machine", "fargate"]).default("machine"),
      cpu: z.literal([1, 2, 4]).default(1),
    })
    .optional(),
});

export type ReadFiles = (paths: string[]) => Promise<{ repository: string; files: (Buffer | null)[] }>;

export type ReadEnvironment = { environment: Environment; template: Template | null };

export const NO_ENVIRONMENT: Environment = { template: null, services: [], install: null, secrets: [], dev: null };

export async function readEnvironment(source: Buffer, read: ReadFiles): Promise<ReadEnvironment> {
  const { packages, tools, setup, cache_on: cacheOn, services, install = null, secrets, dev } = readDeclaration(
    ENVIRONMENT_FILE,
    declaration,
    source.toString(),
  );
  const environment: Environment = {
    template: null,
    services,
    install,
    secrets,
    dev: dev ? { ...dev, ready: dev.ready ?? null } : null,
  };
  // Without any of these the base image already has everything.
  if (!packages.length && !Object.keys(tools).length && !setup) return { environment, template: null };

  const inline = setup?.includes("\n") ?? false;
  if (setup && !inline && !insideRepository(setup)) {
    throw new WorkflowError(`${ENVIRONMENT_FILE} is not valid. setup must be a path inside the repository or a text of several lines`);
  }
  const paths = [...new Set([...(setup && !inline ? [setup] : []), ...cacheOn])];
  const { repository, files: found } = await read(paths);
  const files: Template["files"] = inline ? { [INLINE_SETUP]: Buffer.from(setup!).toString("base64") } : {};
  let size = 0;
  for (const [index, name] of paths.entries()) {
    const file = found[index];
    if (!file) throw new WorkflowError(`${ENVIRONMENT_FILE} names ${name}, which is not a file of the default branch`);
    size += file.length;
    files[name] = file.toString("base64");
  }
  if (size > FILES_LIMIT) throw new WorkflowError(`The files that ${ENVIRONMENT_FILE} names are larger than 1 MB together`);

  const template: Template = {
    packages,
    tools: Object.entries(tools).map(([name, version]) => `${name}@${version}`),
    setup: inline ? INLINE_SETUP : (setup ?? null),
    files,
  };
  // The machines function adds what the base image has.
  const key = createHash("sha256").update(JSON.stringify([repository.toLowerCase(), source.toString(), files])).digest("hex");
  return { environment: { ...environment, template: { key, repository: repository.toLowerCase() } }, template };
}
