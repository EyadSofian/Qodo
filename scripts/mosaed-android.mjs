#!/usr/bin/env node
/**
 * Generates the «مساعد» Android project (a Trusted Web Activity) from
 * android/twa-manifest.json — no prompts, no JDK needed for this step.
 * The build workflow (.github/workflows/mosaed-android.yml) then runs Gradle
 * and signs the APK.
 *
 *   node scripts/mosaed-android.mjs [outDir]
 *
 * @bubblewrap/core is not a dependency of the app: install it anywhere and point
 * BUBBLEWRAP_HOME at that folder (the workflow does this), or have it on the path.
 *
 * The icons are fetched from the live site (iconUrl / maskableIconUrl).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const requireFrom = createRequire(process.env.BUBBLEWRAP_HOME ? `${path.resolve(process.env.BUBBLEWRAP_HOME)}/` : import.meta.url);
const { ConsoleLog, TwaGenerator, TwaManifest } = requireFrom('@bubblewrap/core');

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const manifestPath = path.join(root, 'android', 'twa-manifest.json');
const out = path.resolve(process.argv[2] || path.join(root, 'android', 'build'));

const manifest = new TwaManifest(JSON.parse(fs.readFileSync(manifestPath, 'utf8')));
const problem = manifest.validate();
if (problem) {
  console.error(`twa-manifest.json: ${problem}`);
  process.exit(1);
}
// The icons come over the network; a dropped connection is retried, not fatal.
for (let attempt = 1; ; attempt += 1) {
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  try {
    await new TwaGenerator().createTwaProject(out, manifest, new ConsoleLog('mosaed-android'));
    break;
  } catch (error) {
    if (attempt >= 4) throw error;
    console.warn(`attempt ${attempt} failed (${error.code || error.message}) — retrying`);
    await new Promise((resolve) => setTimeout(resolve, attempt * 3000));
  }
}
console.log(`Android project → ${out} (${manifest.packageId} ${manifest.appVersionName} / ${manifest.appVersionCode})`);
