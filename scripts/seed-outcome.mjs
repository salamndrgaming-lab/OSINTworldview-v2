#!/usr/bin/env node
// Usage: node seed-outcome.mjs <exitCode> <logfile>  ->  ok | skipped | failed | timeout
import { readFileSync } from 'node:fs';
import { classifySeed } from './lib/seed-outcome.mjs';

let log = '';
try { log = readFileSync(process.argv[3], 'utf8'); } catch { /* no log */ }
console.log(classifySeed(Number(process.argv[2]), log));
