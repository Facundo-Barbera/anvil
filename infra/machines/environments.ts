import { GetObjectCommand, NoSuchKey, S3Client } from "@aws-sdk/client-s3";
import { machineTags, templateResultKey, type EnvironmentBuild, type TemplateResult } from "@anvil/protocol";
import { createImage, deleteImage, destroy, imageName, listBuilders, listImages, tagOf, type Machine } from "./fleet";
import { tellBackend } from "./backend";

const s3 = new S3Client();
const minute = 60_000;
// Longer than everything in the script that applies a template may take together, except when it hangs.
export const buildLimit = 60 * minute;

const keyOf = ({ tags }: Machine) => tags[machineTags.environment]!.split("-")[0]!;

export const buildOf = (builder: Machine, state: EnvironmentBuild["state"], log: string | null = null): EnvironmentBuild => ({
  id: builder.id,
  key: keyOf(builder),
  repository: builder.tags[machineTags.repository]!,
  state,
  log,
  started_at: builder.started_at,
});

// Null when this machine left none. An earlier one with the same template can have.
export async function resultOf(key: string, startedAt: string) {
  try {
    const { Body, LastModified } = await s3.send(
      new GetObjectCommand({ Bucket: process.env.BUCKET, Key: templateResultKey(key) }),
    );
    if (!LastModified || LastModified.getTime() < Date.parse(startedAt)) return null;
    return JSON.parse((await Body?.transformToString()) ?? "null") as TemplateResult | null;
  } catch (error) {
    if (error instanceof NoSuchKey) return null;
    throw error;
  }
}

// The builds that this instance told of.
const told = new Set<string>();

// The backend hears of the end before the machine goes, so that a message that did not arrive is sent again a minute later.
async function tend(builder: Machine, now: number) {
  const fail = async (log: string) => {
    await tellBackend({ kind: "build", build: buildOf(builder, "failed", log) });
    await destroy(builder.id);
  };
  if (builder.state !== "stopped") {
    if (now - Date.parse(builder.started_at) > buildLimit) return fail("The machine was not ready after an hour.");
    // The database calls this function for as long as it knows of a build, so it must not miss one.
    if (!told.has(builder.id)) await tellBackend({ kind: "build", build: buildOf(builder, "building") });
    told.add(builder.id);
    return;
  }

  const [image] = await listImages({ Name: "name", Values: [imageName(builder.id)] });
  if (!image) {
    const result = await resultOf(keyOf(builder), builder.started_at);
    if (result?.ok) await createImage(builder);
    else await fail(result?.log ?? "The machine went off before it could say how it went.");
  } else if (image.State === "available") {
    await tellBackend({ kind: "build", build: buildOf(builder, "ready") });
    const others = await listImages({ Name: `tag:${machineTags.repository}`, Values: [builder.tags[machineTags.repository]!] });
    await Promise.all(others.filter(({ CreationDate }) => CreationDate! < image.CreationDate!).map(deleteImage));
    await destroy(builder.id);
  } else if (image.State !== "pending") {
    await deleteImage(image);
    await fail(`AWS could not make the image: ${image.StateReason?.Message ?? image.State}`);
  }
}

let cleanedAt = 0;

// The images that nobody needs any more go.
async function deleteUnused() {
  const images = await listImages({ Name: "tag-key", Values: [machineTags.environment] });
  const repositoryOf = (image: (typeof images)[number]) => tagOf(image, machineTags.repository)!;
  const repositories = [...new Set(images.map(repositoryOf))];
  if (!repositories.length) return;
  const unused = new Set((await tellBackend({ kind: "environments", repositories })) as string[]);
  await Promise.all(images.filter((image) => unused.has(repositoryOf(image))).map(deleteImage));
}

// Says what went wrong. The next minute tries it again.
export async function tendEnvironments(now: number) {
  const problems: string[] = [];
  const report = (what: string) => (error: unknown) => {
    problems.push(`${what}: ${error instanceof Error ? error.message : "unknown"}`);
  };
  const builders = await listBuilders(machineTags.environment).catch((error: unknown) => {
    report("builders")(error);
    return [];
  });
  await Promise.all(builders.map((builder) => tend(builder, now).catch(report(builder.id))));
  // Once an hour at most, by the clock of this instance: nobody calls it at a fixed time.
  if (now - cleanedAt >= 60 * minute) {
    cleanedAt = now;
    await deleteUnused().catch(report("images of environments"));
  }
  return problems;
}
