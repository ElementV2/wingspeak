export {};
// Runs the server (with reload) and the Vite dev server side by side.
const procs = [
  Bun.spawn(['bun', '--watch', 'src/server/main.ts', '--dev'], { stdout: 'inherit', stderr: 'inherit' }),
  Bun.spawn(['bunx', 'vite', '--config', 'src/web/vite.config.ts'], { stdout: 'inherit', stderr: 'inherit' }),
];
const stop = () => {
  for (const p of procs) p.kill();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
await Promise.race(procs.map((p) => p.exited));
stop();
