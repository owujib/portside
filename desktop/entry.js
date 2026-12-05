// Portside.exe entry: the same executable is either the desktop app or, when relaunched by the
// server with PORTSIDE_ROLE=script-host (and Node's --permission model), the isolated script sandbox.
import '../shared/legacy-env.js';
import { isSea } from 'node:sea';

if (isSea()) process.env.PORTSIDE_SEA = '1';
if (process.env.PORTSIDE_ROLE === 'script-host') import('../server/script-host.js');
else import('./main.js');
