#!/usr/bin/env node
// Administration from the server's command line (needs access to the data folder, so it is trusted).
//
//   node admin.js users                          list accounts, their organizations and roles
//   node admin.js reset-password <user> [new]    set a new password (random when omitted); signs the user out everywhere
//   node admin.js disable <user>                 block an account (sign-in and sync stop immediately)
//   node admin.js enable <user>                  unblock it
//   node admin.js sign-out <user>                end every session of the user
//
// Uses the same SYNC_DATA folder as main.js (default ./sync-data). With Docker:
//   docker compose exec dispatch-sync node admin.js users
import path from 'node:path';
import crypto from 'node:crypto';
import { SyncDb } from './db.js';

const [cmd, name, value] = process.argv.slice(2);
const dataDir = path.resolve(process.env.SYNC_DATA || 'sync-data');
const usage = () => {
  console.log('usage: node admin.js users | reset-password <user> [new-password] | disable <user> | enable <user> | sign-out <user>');
  process.exit(cmd ? 1 : 0);
};
if (!cmd || cmd === 'help' || cmd === '--help') usage();

const db = new SyncDb(dataDir);
const fail = (msg) => {
  console.error(msg);
  db.close();
  process.exit(1);
};
const user = () => {
  if (!name) usage();
  return db.userByName(name) || fail(`No account named "${name}" in ${dataDir}`);
};

try {
  if (cmd === 'users') {
    const rows = db.q('SELECT id, username, name, disabled, created FROM users ORDER BY username').all();
    if (!rows.length) console.log(`No accounts yet in ${dataDir}.`);
    for (const u of rows) {
      const orgs = db.orgsFor(u.id).map((o) => `${o.name} (${o.role})`).join(', ') || 'no organization';
      const sessions = db.q('SELECT COUNT(*) AS n FROM tokens WHERE user_id = ?').get(u.id).n;
      console.log(`${u.username.padEnd(20)} ${u.disabled ? 'DISABLED ' : ''}${u.name} · ${orgs} · ${sessions} session(s)`);
    }
  } else if (cmd === 'reset-password') {
    const u = user();
    const pw = value || crypto.randomBytes(9).toString('base64url');
    db.setPassword(u.id, pw); // also ends every session
    console.log(`New password for ${u.username}: ${value ? '(as given)' : pw}`);
    console.log('All of their sessions were ended. They can change it in Dispatch: Sync › Account.');
  } else if (cmd === 'disable' || cmd === 'enable') {
    const u = user();
    db.q('UPDATE users SET disabled = ? WHERE id = ?').run(cmd === 'disable' ? 1 : 0, u.id);
    if (cmd === 'disable') db.q('DELETE FROM tokens WHERE user_id = ?').run(u.id);
    console.log(`${u.username} is now ${cmd}d.`);
  } else if (cmd === 'sign-out') {
    const u = user();
    const n = db.q('DELETE FROM tokens WHERE user_id = ?').run(u.id).changes;
    console.log(`Ended ${n} session(s) of ${u.username}.`);
  } else usage();
} catch (e) {
  fail(e.message);
}
db.close();
