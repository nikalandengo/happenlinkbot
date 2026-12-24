import { createBattleDb } from "../lib/battle-db.mjs";

export default async function () {
  await createBattleDb().cleanup();
  return new Response("OK", { headers: { "Cache-Control": "no-store" } });
}
export const config = { schedule: "15 3 * * *" };
