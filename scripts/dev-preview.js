// Starts the built app on port 4100 with a throwaway data folder (used for UI previews during development).
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
process.env.PORT = process.env.PORT || '4100';
process.env.DISPATCH_DATA = process.env.DISPATCH_DATA || fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-preview-'));
await import('../server/index.js');
