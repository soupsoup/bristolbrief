#!/usr/bin/env node
// Summarize the nginx access logs into daily traffic numbers for the admin Analytics page.
//
// Usage: node scripts/traffic-stats.mjs [--logs /var/log/nginx] [--out /var/www/bristolbrief/.analytics] [--dry-run]
//   --logs     directory holding access.log, access.log.1, access.log.2.gz ...   (env TRAFFIC_LOG_DIR)
//   --out      directory for traffic.json                                          (env ANALYTICS_DIR)
// Run hourly by bristolbrief-analytics.timer (deploy/vps/). Only daily counts are saved; no IP
// addresses are written. A day already saved is replaced only by a copy built from at least as many log lines.
import { createReadStream } from 'node:fs';
import { readdir, readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { createGunzip } from 'node:zlib';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { createSummarizer, mergeDays } from './lib/logstats.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const logDir = opt('--logs', process.env.TRAFFIC_LOG_DIR || '/var/log/nginx');
const outDir = opt('--out', process.env.ANALYTICS_DIR || '/var/www/bristolbrief/.analytics');
const dryRun = args.includes('--dry-run');

async function* lines(file) {
  const input = createReadStream(file);
  const stream = file.endsWith('.gz') ? input.pipe(createGunzip()) : input;
  for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) yield line;
}

const files = (await readdir(logDir)).filter((f) => /^access\.log(\.\d+)?(\.gz)?$/.test(f)).sort();
if (!files.length) {
  console.error(`No access logs found in ${logDir}. Is the user in the adm group?`);
  process.exit(1);
}

// One pass over every file so a day split across a rotation is counted whole.
async function* all() {
  for (const f of files) {
    try {
      yield* lines(join(logDir, f));
    } catch (err) {
      console.error(`Skipping ${f}: ${err.message}`);
    }
  }
}
const summarizer = createSummarizer();
for await (const line of all()) summarizer.add(line);
const fresh = summarizer.finish();

const target = join(outDir, 'traffic.json');
let saved = [];
try {
  saved = JSON.parse(await readFile(target, 'utf8')).days ?? [];
} catch {
  /* first run */
}
const days = mergeDays(saved, fresh);
const doc = { updated: new Date().toISOString(), source: 'nginx access logs', days };

console.log(`${files.length} log files, ${fresh.length} days parsed, ${days.length} days saved, newest ${days.at(-1)?.date ?? '-'}`);
if (!dryRun) {
  await mkdir(outDir, { recursive: true });
  const tmp = `${target}.tmp`;
  await writeFile(tmp, JSON.stringify(doc) + '\n');
  await rename(tmp, target);
}
