// Dispatch.exe entry: the same executable is either the desktop app or, when relaunched by the
// server with DISPATCH_ROLE=script-host (and Node's --permission model), the isolated script sandbox.
import { isSea } from 'node:sea';

if (isSea()) process.env.DISPATCH_SEA = '1';
if (process.env.DISPATCH_ROLE === 'script-host') import('../server/script-host.js');
else import('./main.js');
