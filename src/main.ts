#!/usr/bin/env bun
import { buildCli } from './cli/main.ts';

buildCli()
  .parseAsync(process.argv)
  .catch((err: Error) => {
    process.stderr.write(`keep: ${err.message}\n`);
    process.exit(1);
  });
