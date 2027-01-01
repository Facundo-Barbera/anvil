import {
  BatchDeleteImageCommand,
  DescribeImagesCommand,
  ECRClient,
  ImageNotFoundException,
  paginateListImages,
} from "@aws-sdk/client-ecr";
import { machineTags, type BuiltContainer, type WantedServer } from "@anvil/protocol";
import { containerBuildScript } from "./boot-script";
import { buildLimit, resultOf } from "./environments";
import { baseOfContainers, destroy, listBuilders, startContainerBuilder, type Machine } from "./fleet";
import { settings } from "./settings";
import { tellBackend } from "./backend";

const ecr = new ECRClient();
const minute = 60_000;

export const imageOf = (container: string) => `${settings.repositoryUri}:${container}`;

async function exists(container: string) {
  try {
    await ecr.send(new DescribeImagesCommand({ repositoryName: settings.repository, imageIds: [{ imageTag: container }] }));
    return true;
  } catch (error) {
    if (error instanceof ImageNotFoundException) return false;
    throw error;
  }
}

// People with the same repository share it, like the image of an environment. A project without a template gets the one
// that has only what every machine has.
export async function containerFor({ template, resultUrl }: Pick<WantedServer, "template" | "resultUrl">) {
  const { image, installed } = await baseOfContainers();
  const container = `${template?.key ?? "standard"}-${installed}`;
  const ready = await exists(container);
  if (!ready) await startContainerBuilder(container, image, containerBuildScript(imageOf(container), template, resultUrl));
  return { container, ready };
}

// The website hears of the end before the machine goes, so a message that did not arrive is sent again a minute later.
async function tend({ id, state, started_at, tags }: Machine, now: number) {
  const late = now - Date.parse(started_at) > buildLimit;
  if (state !== "stopped" && !late) return;
  const container = tags[machineTags.container]!;
  const ok = await exists(container);
  const log = ok
    ? null
    : late
      ? "The machine was not ready after an hour."
      : ((await resultOf(`container-${container.split("-")[0]}`, started_at))?.log ?? "The machine went off before it could say how it went.");
  const built: BuiltContainer = { container, ok, log, started_at };
  await tellBackend({ kind: "container", built });
  await destroy(id);
}

let cleanedAt = 0;

// Once an hour at most, the containers that no dev server needs any more go. While Fargate is off that is all of them.
async function deleteUnused() {
  const kept: string[] = [];
  for await (const { imageIds = [] } of paginateListImages({ client: ecr }, { repositoryName: settings.repository, filter: { tagStatus: "TAGGED" } })) {
    kept.push(...imageIds.flatMap(({ imageTag }) => imageTag ?? []));
  }
  if (!kept.length) return;
  const unused = (await tellBackend({ kind: "containers", containers: kept })) as string[];
  if (!unused.length) return;
  await ecr.send(new BatchDeleteImageCommand({ repositoryName: settings.repository, imageIds: unused.slice(0, 100).map((imageTag) => ({ imageTag })) }));
}

type Report = (what: string) => (error: unknown) => void;

export async function tendContainers(now: number, report: Report) {
  const builders = await listBuilders(machineTags.container);
  await Promise.all(builders.map((builder) => tend(builder, now).catch(report(builder.id))));
  if (now - cleanedAt >= 60 * minute) {
    cleanedAt = now;
    await deleteUnused();
  }
}
