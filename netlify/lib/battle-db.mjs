import { getDatabase } from "@netlify/database";
import { randomUUID } from "node:crypto";

let cachedDb;
export function createBattleDb() {
  return cachedDb ??= buildDb();
}
function buildDb() {
  const { pool } = getDatabase();
  const query = (sql, params = []) => pool.query(sql, params).then(r => r.rows);
  const one = async (sql, params = []) => (await query(sql, params))[0] ?? null;
  return {
    cleanup: () => query("DELETE FROM hl_battles WHERE expires_at < now()"),
    async seen(id) {
      await query("INSERT INTO hl_users(telegram_id) VALUES($1) ON CONFLICT(telegram_id) DO UPDATE SET last_seen=now() WHERE hl_users.last_seen < now()-interval '5 minutes'", [id]);
    },
    user: id => one("SELECT premium, invites FROM hl_users WHERE telegram_id=$1", [id]),
    async invites(id, value) {
      await query("UPDATE hl_users SET invites=$2 WHERE telegram_id=$1", [id, value]);
    },
    async premium(id, value) {
      return Boolean(await one("UPDATE hl_users SET premium=$2 WHERE telegram_id=$1 RETURNING telegram_id", [id, value]));
    },
    async forget(id) {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        await c.query("DELETE FROM hl_battles WHERE initiator=$1 OR opponent=$1", [id]);
        await c.query("DELETE FROM hl_users WHERE telegram_id=$1", [id]);
        await c.query("COMMIT");
      } catch(e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
    },
    async create(a, b, updateId) {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        await c.query("SELECT pg_advisory_xact_lock($1::bigint)", [a]);
        await c.query("DELETE FROM hl_battles WHERE expires_at < now()");
        const duplicate = (await c.query("SELECT * FROM hl_battles WHERE request_update=$1", [updateId])).rows[0];
        if (duplicate) { await c.query("COMMIT"); return duplicate; }
        const count = Number((await c.query("SELECT count(*) AS n FROM hl_battles WHERE initiator=$1 AND created_at>now()-interval '1 hour'", [a])).rows[0].n);
        const recent = (await c.query("SELECT 1 FROM hl_battles WHERE initiator=$1 AND created_at>now()-interval '1 minute'", [a])).rowCount;
        if (count >= 3 || recent) { await c.query("COMMIT"); return null; }
        // Older pending challenges are cancelled when a new one is created.
        await c.query("UPDATE hl_battles SET state='cancelled',score_a=NULL,score_b=NULL,initiator_label=NULL,opponent_label=NULL WHERE initiator=$1 AND state IN ('confirm','waiting','invited')", [a]);
        const row = (await c.query("INSERT INTO hl_battles(id,request_update,initiator,opponent,state) VALUES($1,$2,$3,$4,'confirm') RETURNING *", [randomUUID(), updateId, a, b])).rows[0];
        await c.query("COMMIT"); return row;
      } catch(e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
    },
    get: id => one("SELECT * FROM hl_battles WHERE id=$1 AND expires_at>now()", [id]),
    confirm: (id,a,score,label) => one("UPDATE hl_battles SET state='waiting',score_a=$3::jsonb,initiator_label=$4 WHERE id=$1 AND initiator=$2 AND state='confirm' AND expires_at>now() RETURNING *", [id,a,JSON.stringify(score),label]),
    async invite(id,a) {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        const b = (await c.query("SELECT * FROM hl_battles WHERE id=$1 AND initiator=$2 AND state='waiting' AND expires_at>now() FOR UPDATE",[id,a])).rows[0];
        if (!b) { await c.query("COMMIT"); return null; }
        await c.query("SELECT pg_advisory_xact_lock($1::bigint)", [b.opponent]);
        const eligible = (await c.query("SELECT 1 FROM hl_users WHERE telegram_id=$1 AND invites=true", [b.opponent])).rowCount;
        const recent = (await c.query("SELECT 1 FROM hl_battles WHERE opponent=$1 AND invited_at>now()-interval '10 minutes'",[b.opponent])).rowCount;
        if (!eligible || recent) { await c.query("COMMIT"); return null; }
        const row = (await c.query("UPDATE hl_battles SET state='invited',invited_at=now() WHERE id=$1 RETURNING *",[id])).rows[0];
        await c.query("COMMIT"); return row;
      } catch(e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
    },
    resetInvite: id => one("UPDATE hl_battles SET state='waiting' WHERE id=$1 AND state='invited' RETURNING id", [id]),
    complete: (id,b,score,label) => one("UPDATE hl_battles SET state='completed',score_b=$3::jsonb,opponent_label=$4 WHERE id=$1 AND opponent=$2 AND state IN ('waiting','invited') AND expires_at>now() RETURNING *",[id,b,JSON.stringify(score),label]),
    cancel: (id,user) => one("UPDATE hl_battles SET state='cancelled',score_a=NULL,score_b=NULL,initiator_label=NULL,opponent_label=NULL WHERE id=$1 AND (initiator=$2 OR opponent=$2) AND state IN ('confirm','waiting','invited') AND expires_at>now() RETURNING *", [id,user]),
    latest: id => one("SELECT * FROM hl_battles WHERE (initiator=$1 OR opponent=$1) AND state='completed' AND expires_at>now() ORDER BY created_at DESC LIMIT 1", [id]),
    claimDelivery: (id, who) => who === "a"
      ? one("UPDATE hl_battles SET delivered_a=true WHERE id=$1 AND state='completed' AND NOT delivered_a RETURNING id", [id])
      : one("UPDATE hl_battles SET delivered_b=true WHERE id=$1 AND state='completed' AND NOT delivered_b RETURNING id", [id]),
  };
}
