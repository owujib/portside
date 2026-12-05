// Before 2.4 the app was called Dispatch and read DISPATCH_* environment variables.
// Import this first: it copies each DISPATCH_X to PORTSIDE_X when PORTSIDE_X isn't set, so old settings keep working.
for (const [k, v] of Object.entries(process.env)) {
  if (k.startsWith('DISPATCH_')) {
    const n = 'PORTSIDE_' + k.slice('DISPATCH_'.length);
    if (process.env[n] === undefined) process.env[n] = v;
  }
}
