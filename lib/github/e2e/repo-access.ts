import assert from "node:assert/strict";
import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeliveryRecord, ThreadRepository } from "@/lib/contracts/pr11";
import { git } from "@/worker/repo/git";
import { checkout, saveCommits } from "@/worker/repo/workspace";
import { gitHubApp } from "../action/app";
import type { ActionRequest } from "../action/protocol";
import { runAction } from "../action/run";
import { repositoryAccess } from "../service";
import { trustedActionWriteAccess } from "../write-access";
import { fakeGitHub, REPOSITORY } from "./fake-github";

const PLAN_1 = { version: 1, sha256: "a".repeat(64) };
const PLAN_2 = { version: 2, sha256: "b".repeat(64) };

async function main() {
  const root = await mkdtemp(join(tmpdir(), "anvil-repo-access-"));
  let github: Awaited<ReturnType<typeof fakeGitHub>> | undefined;

  try {
    const fake = (github = await fakeGitHub(root));
    const threads = new Map<string, ThreadRepository>();
    const deliveries = new Map<string, DeliveryRecord>();
    const app = gitHubApp(fake.config);
    const access = repositoryAccess(
      {
        load: async (threadId) => threads.get(threadId) ?? null,
        saveDelivery: async (threadId, record) => void deliveries.set(threadId, record),
      },
      trustedActionWriteAccess((request) => runAction(app, request as ActionRequest), {
        downloadUrl: async (_threadId, commit) => fake.bundleUrl(commit),
      }),
    );

    const addThread = (threadId: string, fields: Partial<ThreadRepository>) => {
      const thread: ThreadRepository = {
        threadId,
        title: `Work of ${threadId}`,
        state: "running",
        repository: REPOSITORY,
        access: "write",
        askFirst: false,
        latestPlan: null,
        approvedPlan: null,
        delivery: null,
        ...fields,
      };
      threads.set(threadId, thread);
      return thread;
    };
    const work = async (threadId: string) => {
      const grant = await access.grant(threadId);
      const directory = join(root, threadId);
      const { base } = await checkout(grant, directory);
      const change = async (message: string) => {
        await appendFile(join(directory, "notes.txt"), `${message}\n`);
        const saved = await saveCommits(directory, base, message, join(root, `${threadId}.bundle`));
        assert(saved);
        fake.shareBundle(saved.commit, saved.bundle);
        return saved.commit;
      };
      return { grant, directory, change };
    };
    const refused = (code: string) => ({ code });
    const check = async (name: string, run: () => Promise<void>) => {
      await run();
      console.log(`ok  ${name}`);
    };

    await check("a thread without repository access gets no token", async () => {
      addThread("none", { access: "none" });
      await assert.rejects(access.grant("none"), refused("access_not_allowed"));
      assert.equal(fake.tokens.size, 0);
    });

    await check("a read-only thread cannot push", async () => {
      addThread("read", { access: "read", delivery: { pullRequest: {} } });
      const { grant, directory, change } = await work("read");
      assert.equal(grant.access, "read");
      const commit = await change("not allowed");
      await assert.rejects(git(directory, ["push", grant.cloneUrl, "HEAD:refs/heads/sneaky"], grant.token), /403/);
      await assert.rejects(git(directory, ["push", "origin", "HEAD:refs/heads/sneaky"], grant.token));
      await assert.rejects(access.deliver("read", commit), refused("access_not_allowed"));
      assert.deepEqual(Object.keys(fake.branches()), ["main"]);
    });

    await check("with ask_first, write access appears only after approval of the latest plan", async () => {
      const thread = addThread("ask", { askFirst: true, delivery: {} });
      const { grant, change } = await work("ask");
      assert.equal(grant.access, "read");
      const commit = await change("waits for approval");
      await assert.rejects(access.deliver("ask", commit), refused("access_not_allowed"));

      thread.latestPlan = PLAN_2;
      thread.approvedPlan = PLAN_1;
      await assert.rejects(access.deliver("ask", commit), refused("access_not_allowed"));
      assert.deepEqual(Object.keys(fake.branches()), ["main"]);

      thread.approvedPlan = PLAN_2;
      assert.equal((await access.grant("ask")).access, "write");
      await access.deliver("ask", commit);
      assert.equal(fake.branches()["anvil/ask"], commit);
    });

    await check("the agent never holds a write token, even with write access", async () => {
      addThread("holds", {});
      const { grant, directory, change } = await work("holds");
      assert.equal(grant.access, "write");
      assert.deepEqual(fake.tokens.get(grant.token)?.permissions, { contents: "read" });
      await change("local only");
      await assert.rejects(git(directory, ["push", grant.cloneUrl, "HEAD:refs/heads/sneaky"], grant.token), /403/);
    });

    await check("a branch and a pull request appear only when asked", async () => {
      const thread = addThread("asked", {});
      const { change } = await work("asked");
      const first = await change("first change");
      assert.deepEqual(await access.deliver("asked", first), { status: "kept", commit: first });
      assert.equal(fake.branches()["anvil/asked"], undefined);

      thread.delivery = { branch: "feat/notes" };
      await access.deliver("asked", first);
      assert.equal(fake.branches()["feat/notes"], first);
      assert.equal(fake.pullRequests.length, 0);

      thread.state = "done";
      thread.delivery = { branch: "feat/notes", pullRequest: { title: "Add notes" } };
      const second = await change("second change");
      await access.deliver("asked", second);
      await access.deliver("asked", second);
      assert.equal(fake.branches()["feat/notes"], second);
      assert.equal(fake.pullRequests.length, 1);
      assert.equal(deliveries.get("asked")?.pullRequestUrl, fake.pullRequests[0].html_url);
    });

    await check("the default branch, existing history and ended threads are protected", async () => {
      const main = fake.branches().main;
      const thread = addThread("guard", { delivery: { branch: "main" } });
      const { change } = await work("guard");
      const commit = await change("unrelated change");
      await assert.rejects(access.deliver("guard", commit), refused("branch_not_allowed"));
      thread.delivery = { branch: "bad..name" };
      await assert.rejects(access.deliver("guard", commit), refused("branch_not_allowed"));
      thread.delivery = { branch: "feat/notes" };
      const notes = fake.branches()["feat/notes"];
      await assert.rejects(access.deliver("guard", commit), refused("push_rejected"));
      assert.equal(fake.branches()["feat/notes"], notes);
      assert.equal(fake.branches().main, main);
      thread.delivery = {};
      thread.state = "canceled";
      await assert.rejects(access.deliver("guard", commit), refused("invalid_state"));
      await assert.rejects(access.grant("guard"), refused("invalid_state"));
    });

    await check("a repository without the app is refused, and write tokens are revoked after use", async () => {
      addThread("other", { repository: "example/other" });
      await assert.rejects(access.grant("other"), refused("repository_not_installed"));
      const writers = [...fake.tokens.values()].filter(({ permissions }) => Object.values(permissions).includes("write"));
      assert(writers.length > 0);
      assert(writers.every(({ revoked, repositories }) => revoked && repositories.join() === "shop"));
    });
  } finally {
    await github?.close();
    await rm(root, { recursive: true, force: true });
  }
}

void main();
