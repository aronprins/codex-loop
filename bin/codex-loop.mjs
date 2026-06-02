#!/usr/bin/env node

import { main } from '../src/codex-loop.mjs';

main(process.argv.slice(2)).catch((error) => {
  const message = error && error.message ? error.message : String(error);
  console.error(`codex-loop: ${message}`);
  process.exitCode = 1;
});
