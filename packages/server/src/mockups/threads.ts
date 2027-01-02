import "server-only";
import { z } from "zod";
import { row } from "../database/client";
import { sql } from "../database/sql";
import { askedByThread } from "./input";
import { deleteMockup, MockupError, presentList, presentMockup, saveMockup } from "./store";

// What the tools of a thread do with the mockups of its project. An error is for its agent to read.
export async function mockupsOfThread(threadId: string, value: unknown): Promise<Record<string, unknown>> {
  const asked = askedByThread.safeParse(value);
  if (!asked.success) return { error: z.prettifyError(asked.error) };
  const thread = await row<{ owner_id: string; project_id: string | null }>("Loading the project of the thread", sql`select owner_id, project_id from threads where id = ${threadId}`);
  if (!thread?.project_id) return { error: "This thread has no project, and a mockup belongs to one." };
  const projectId = thread.project_id;
  const scope = { ownerId: thread.owner_id, projectIds: [projectId] };
  const { data } = asked;
  try {
    switch (data.action) {
      case "save":
        return await saveMockup(scope, projectId, { clientId: null, threadId }, data.mockup);
      case "list":
        return { mockups: await presentList(scope, { planId: data.plan_id }) };
      case "get":
        return await presentMockup(scope, { projectId, slug: data.mockup }, data.version);
      case "delete":
        return { deleted: await deleteMockup(scope, { projectId, slug: data.mockup }) };
    }
  } catch (error) {
    if (error instanceof MockupError) return { error: error.message };
    throw error;
  }
}
