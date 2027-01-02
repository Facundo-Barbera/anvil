import "server-only";
import { randomUUID } from "node:crypto";
import { row, rows } from "../database/client";
import { nothing, sql } from "../database/sql";
import { mockupUrl } from "../mcp/links";
import { connection } from "../router/server";
import { ENTRY } from "./files";
import type { MockupInput } from "./input";

// Whose mockups: of one person, and with projectIds only in those projects. Every question here has it.
export type MockupScope = { ownerId: string; projectIds: string[] | null };
// Who saves a version: a bot, a thread, or a bot for a thread.
type Author = { clientId: string | null; threadId: string | null };

export class MockupError extends Error {
  constructor(
    readonly code: "invalid_input" | "not_found",
    message: string,
  ) {
    super(message);
  }
}

export type Mockup = {
  id: string;
  slug: string;
  title: string;
  description: string;
  proposal_group: string | null;
  plan: { id: string; title: string } | null;
  project: { id: string; name: string };
  latest_version: number;
  updated_at: string;
};

export type MockupVersion = {
  // Of its files, and not the one of the mockup.
  id: string;
  version: number;
  files: { path: string; size: number }[];
  note: string | null;
  bot: string | null;
  thread_id: string | null;
  recipe_run_id: string | null;
  created_at: string;
};

const within = ({ ownerId, projectIds }: MockupScope) =>
  sql`p.owner_id = ${ownerId} and p.access_lost_at is null ${projectIds ? sql`and p.id = any(${projectIds})` : nothing}`;

const MOCKUP = sql`m.id, m.slug, m.title, m.description, m.proposal_group, m.latest_version, m.updated_at, json_build_object('id', p.id, 'name', p.name) as project,
  (select json_build_object('id', t.id, 'title', t.title) from threads t where t.id = m.plan_id) as plan`;
const VERSION = sql`v.id, v.version, v.files, v.note, v.thread_id, v.recipe_run_id, v.created_at, (select c.name from clients c where c.id = v.client_id) as bot`;

function storage() {
  const files = connection()?.mockups;
  if (!files) throw new Error("The storage of mockups is not connected");
  return files;
}

// Each one with its latest version, what changed last first.
export const listMockups = (scope: MockupScope, { projectId, planId }: { projectId?: string; planId?: string } = {}) =>
  rows<Mockup & { latest: MockupVersion }>("Listing the mockups", sql`
    select ${MOCKUP}, (select row_to_json(latest) from (select ${VERSION} from mockup_versions v where v.mockup_id = m.id and v.version = m.latest_version) latest) as latest
    from mockups m join projects p on p.id = m.project_id
    where ${within(scope)} ${projectId ? sql`and p.id = ${projectId}` : nothing} ${planId ? sql`and m.plan_id = ${planId}` : nothing}
    order by m.updated_at desc`);

// By its id, or by its slug in a project. Null when there is none that this person or bot reaches.
export async function readMockup(scope: MockupScope, which: { id: string } | { projectId: string; slug: string }) {
  const mockup = await row<Mockup>("Loading the mockup", sql`
    select ${MOCKUP} from mockups m join projects p on p.id = m.project_id
    where ${within(scope)} and ${"id" in which ? sql`m.id = ${which.id}` : sql`p.id = ${which.projectId} and m.slug = ${which.slug}`}`);
  if (!mockup) return null;
  const versions = await rows<MockupVersion>("Loading the versions of the mockup", sql`
    select ${VERSION} from mockup_versions v where v.mockup_id = ${mockup.id} order by v.version desc`);
  return { ...mockup, versions };
}

// The run that a thread works for, if it is a thread of this project.
async function threadIn(scope: MockupScope, projectId: string, threadId: string, isPlan: boolean) {
  const found = await row<{ run_id: string | null }>("Loading the thread of the mockup", sql`
    select t.recipe_run_id as run_id from threads t join projects p on p.id = t.project_id
    where ${within(scope)} and p.id = ${projectId} and t.id = ${threadId} ${isPlan ? sql`and t.latest_plan_version is not null` : nothing}`);
  if (!found) throw new MockupError("not_found", `This project has no such ${isPlan ? "plan" : "thread"}: ${threadId}.`);
  return found.run_id;
}

// Makes the mockup, or the next version of the one with this slug. Its files are there before anything leads to them.
export async function saveMockup(scope: MockupScope, projectId: string, author: Author, input: MockupInput) {
  const [runId] = await Promise.all([
    author.threadId ? threadIn(scope, projectId, author.threadId, false) : null,
    input.plan_id ? threadIn(scope, projectId, input.plan_id, true) : null,
  ]);
  const files = (input.files ?? [{ path: ENTRY, content: input.html!, encoding: "utf8" as const }]).map(({ path, content, encoding }) => ({ path, body: Buffer.from(content, encoding) }));
  const listed = files.map(({ path, body }) => ({ path, size: body.length }));
  const id = randomUUID();
  const { title = null, description = null, group = null, plan_id: planId = null, note = null } = input;
  const store = storage();
  try {
    await store.put(id, files);
    // Two that are saved at the same time wait for each other at the row of the mockup, so each gets a number of its own.
    const saved = await row<{ mockup_id: string; version: number }>("Saving the mockup", sql`
      with saved as (
        insert into mockups as m (owner_id, project_id, slug, title, description, proposal_group, plan_id, latest_version)
        select p.owner_id, p.id, ${input.mockup}::text, coalesce(${title}::text, ${input.mockup}::text), coalesce(${description}::text, ''), ${group}::text, ${planId}::text, 1
        from projects p where ${within(scope)} and p.id = ${projectId}
        on conflict (project_id, slug) do update set latest_version = m.latest_version + 1, title = coalesce(${title}::text, m.title),
          description = coalesce(${description}::text, m.description), proposal_group = coalesce(${group}::text, m.proposal_group),
          plan_id = coalesce(${planId}::text, m.plan_id), updated_at = clock_timestamp()
        returning m.id, m.latest_version
      )
      insert into mockup_versions (id, mockup_id, version, files, note, client_id, thread_id, recipe_run_id)
      select ${id}::uuid, saved.id, saved.latest_version, ${JSON.stringify(listed)}::jsonb, ${note}::text, ${author.clientId}::uuid, ${author.threadId}::text, ${runId}::text from saved
      returning mockup_id, version`);
    if (!saved) throw new MockupError("not_found", "There is no such project.");
    return { mockup: input.mockup, version: saved.version, url: mockupUrl(saved.mockup_id, saved.version) };
  } catch (error) {
    await store.remove(id, files.map(({ path }) => path));
    throw error;
  }
}

// All of its versions, and their files. Whether there was one.
export async function deleteMockup(scope: MockupScope, which: { id: string } | { projectId: string; slug: string }) {
  const gone = await row<{ versions: Pick<MockupVersion, "id" | "files">[] }>("Deleting the mockup", sql`
    delete from mockups m using projects p
    where p.id = m.project_id and ${within(scope)} and ${"id" in which ? sql`m.id = ${which.id}` : sql`p.id = ${which.projectId} and m.slug = ${which.slug}`}
    returning (select json_agg(json_build_object('id', v.id, 'files', v.files)) from mockup_versions v where v.mockup_id = m.id) as versions`);
  await Promise.all((gone?.versions ?? []).map(({ id, files }) => storage().remove(id, files.map(({ path }) => path))));
  return gone !== null;
}

const savedBy = ({ bot, thread_id, recipe_run_id, created_at, note, version }: MockupVersion) => ({ version, note, saved_by_bot: bot, thread_id, recipe_run_id, saved_at: created_at });

const about = ({ id, slug, title, description, proposal_group, plan, project, latest_version }: Mockup) => ({
  mockup: slug, project: project.name, title, description, group: proposal_group, plan_id: plan?.id ?? null, latest_version, url: mockupUrl(id),
});

// The same for bots and for threads.
export const presentList = async (scope: MockupScope, filter: { projectId?: string; planId?: string }) =>
  (await listMockups(scope, filter)).map(({ latest, ...mockup }) => ({ ...about(mockup), latest: savedBy(latest) }));

export async function presentMockup(scope: MockupScope, which: { projectId: string; slug: string }, version?: number) {
  const mockup = await readMockup(scope, which);
  if (!mockup) throw new MockupError("not_found", `This project has no mockup ${which.slug}. list_mockups shows them.`);
  const shown = mockup.versions.find((one) => one.version === (version ?? mockup.latest_version));
  if (!shown) throw new MockupError("not_found", `${which.slug} has no version ${version}. Its latest one is ${mockup.latest_version}.`);
  return {
    ...about(mockup),
    url: mockupUrl(mockup.id, shown.version),
    version: shown.version,
    html: await storage().text(shown.id, ENTRY),
    files: shown.files,
    versions: mockup.versions.map(savedBy),
  };
}
