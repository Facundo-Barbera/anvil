import "server-only";
import { row } from "@anvil/server/database/client";
import { sql } from "@anvil/server/database/sql";
import type { MonthArgs, MonthAnswer } from "./report";

// The machines of a month and what it cost, for one person and in one question.
export const monthOf = async (ownerId: string, { p_from: from, p_to: to, p_prices: prices, p_view: view }: MonthArgs) =>
  (await row<{ answer: MonthAnswer }>("Loading the machines", sql`
    select machines_of_month(p_owner => ${ownerId}, p_from => ${from}, p_to => ${to}, p_prices => ${JSON.stringify(prices)}, p_view => ${JSON.stringify(view)})
      || jsonb_build_object(
        'environments', (select to_jsonb(e) from environment_hours(${ownerId}, ${from}, ${to}) e),
        'servers', (select to_jsonb(s) from dev_server_hours(${ownerId}, ${from}, ${to}) s)) as answer`))!.answer;
