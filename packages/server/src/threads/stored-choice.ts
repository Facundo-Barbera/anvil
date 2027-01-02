import "server-only";
import { defaultChoice, readChoice, type ModelChoice, type StoredChoice } from "@anvil/protocol";
import { row } from "../database/client";
import { sql, type Sql } from "../database/sql";
import { choiceOf } from "./choice";

const stored = async (question: Sql) => (await row<StoredChoice>("Loading the choice of a model", question)) ?? {};

export const choiceOfThread = async (id: string) => choiceOf(await stored(sql`select agent, model, effort, fast from threads where id = ${id}`));
export const choiceOfProject = async (id?: string) =>
  (id && readChoice(await stored(sql`select agent, model, effort, fast from projects where id = ${id}`))) || defaultChoice;

// What new threads and runs of the project use. False when the owner has no such project.
export const chooseForProject = async (ownerId: string, id: string, { agent, model, effort, fast }: ModelChoice) =>
  (await row("Choosing the model of a project", sql`
    update projects set agent = ${agent}, model = ${model}, effort = ${effort}, fast = ${fast} where id = ${id} and owner_id = ${ownerId} returning id`)) !== null;
