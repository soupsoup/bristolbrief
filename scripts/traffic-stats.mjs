#!/usr/bin/env node
// Summarize the nginx access logs into daily traffic numbers for the admin Analytics page.
//
// Usage: node scripts/traffic-stats.mjs [--logs /var/log/nginx] [--out /var/www/bristolbrief/.analytics] [--dry-run] [--reset]
//   --logs     directory holding bristolbrief.access.log, .1, .2.gz ...           (env TRAFFIC_LOG_DIR)
//   --out      directory for traffic.json                                          (env ANALYTICS_DIR)
//   --reset    ignore the saved days and rebuild from the logs
//   --allow-shared   use the shared access.log when there is no bristolbrief.access.log (only if this is the only site on the server)
// The site's own log (bristolbrief.access.log, set up in deploy/vps/nginx-bristolbrief.conf) is required: the
// shared access.log mixes every site on the server and does not say which request was for which.
// Run hourly by bristolbrief-analytics.timer (deploy/vps/). Only daily counts are saved; no IP
// addresses are written. A day already saved is replaced only by a copy built from at least as many log lines.
import { createReadStream } from 'node:fs';
import { readdir, readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { createGunzip } from 'node:zlib';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { createSummarizer, mergeDays } from './lib/logstats.mjs';

// Bump when the counting rules change; a saved file with another version is rebuilt from the logs.
const FORMAT_VERSION = 2;

const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const logDir = opt('--logs', process.env.TRAFFIC_LOG_DIR || '/var/log/nginx');
const outDir = opt('--out', process.env.ANALYTICS_DIR || '/var/www/bristolbrief/.analytics');
const dryRun = args.includes('--dry-run');
const reset = args.includes('--reset');
const allowShared = args.includes('--allow-shared');

async function* lines(file) {
  const input = createReadStream(file);
  const stream = file.endsWith('.gz') ? input.pipe(createGunzip()) : input;
  for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) yield line;
}

const all_ = await readdir(logDir);
const own = all_.filter((f) => /^bristolbrief\.access\.log(\.\d+)?(\.gz)?$/.test(f)).sort();
const shared = all_.filter((f) => /^access\.log(\.\d+)?(\.gz)?$/.test(f)).sort();
const usingSharedLog = !own.length;
if (usingSharedLog && !allowShared) {
  console.error(
    `No bristolbrief.access.log in ${logDir}. The shared access.log mixes every site on this server, so it is not used.\n` +
      'Give Bristol Brief its own log: see "Analytics" in deploy/vps/SETUP.md (access_log in the nginx config), or pass --allow-shared if this is the only site.',
  );
  process.exit(1);
}
const files = usingSharedLog ? shared : own;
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
const { lines: kept, foreign, untagged } = summarizer.stats;

const target = join(outDir, 'traffic.json');
let saved = [];
try {
  const old = JSON.parse(await readFile(target, 'utf8'));
  // Days saved under older counting rules, or from a log that mixed in other sites, are not kept.
  if (!reset && old.version === FORMAT_VERSION) saved = old.days ?? [];
  else console.error(`Rebuilding from the logs (${reset ? '--reset' : 'saved file is from older counting rules'}).`);
} catch {
  /* first run */
}
const days = mergeDays(saved, fresh);
// mixedLogs: some counted lines had no host, so other sites' requests may be included.
const doc = {
  version: FORMAT_VERSION,
  updated: new Date().toISOString(),
  source: 'nginx access logs',
  mixedLogs: usingSharedLog || untagged > 0,
  logFiles: files,
  days,
};

console.log(`${files.length} log files, ${kept} lines counted${foreign ? `, ${foreign} for other sites skipped` : ''}${untagged ? `, ${untagged} without a host field` : ''}, ${fresh.length} days parsed, ${days.length} days saved, newest ${days.at(-1)?.date ?? '-'}`);
if (!dryRun) {
  await mkdir(outDir, { recursive: true });
  const tmp = `${target}.tmp`;
  await writeFile(tmp, JSON.stringify(doc) + '\n');
  await rename(tmp, target);
}
