#!/usr/bin/env node
// Starts the Portside sync server.
//   SYNC_DATA         data folder (default ./sync-data)
//   SYNC_PORT         port (default 4800)
//   SYNC_HOST         address to listen on (default 127.0.0.1; the Docker image uses 0.0.0.0)
//   SYNC_SETUP_TOKEN  if set, first-run setup must present this token
//   SYNC_TLS_CERT / SYNC_TLS_KEY  serve HTTPS directly (otherwise put it behind a TLS reverse proxy)
//   SYNC_LOG          set to 1 to log each request (method, path, user)
import path from 'node:path';
import { createSyncServer, VERSION } from './server.js';

const dataDir = path.resolve(process.env.SYNC_DATA || 'sync-data');
const port = Number(process.env.SYNC_PORT) || 4800;
const host = process.env.SYNC_HOST || '127.0.0.1';
const { server, db, tls, close } = createSyncServer({ dataDir, log: process.env.SYNC_LOG ? console.log : () => {} });
server.listen(port, host, () => {
  console.log(`Portside sync server ${VERSION} on ${tls ? 'https' : 'http'}://${host}:${server.address().port}  (data: ${dataDir})`);
  if (db.userCount() === 0) console.log('No users yet: connect from Portside (Sync, in the status bar) to create the first account and organization.');
  if (!tls && !['127.0.0.1', 'localhost', '::1'].includes(host)) console.log('Note: serving plain HTTP. Put it behind a TLS reverse proxy or set SYNC_TLS_CERT/SYNC_TLS_KEY.');
});
const stop = () => close().then(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
