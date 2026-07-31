/*
 * Tencent is pleased to support the open source community by making
 * Hippy available.
 *
 * Copyright (C) 2017-2026 THL A29 Limited, a Tencent company.
 * All rights reserved.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *   http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { createHippyConfig } from './hippy-vite.config.mjs';

const args = process.argv.slice(2);
const watch = args.includes('--watch');
const platforms = args.filter(a => !a.startsWith('--'));
if (!platforms.length) {
  console.error('usage: node ./scripts/vite/build.mjs <platform> [...platforms] [--watch]');
  process.exit(1);
}

const demoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

async function buildPlatform(platform) {
  // The vendor bundle must be built first: the business build resolves the shared packages
  // against it rather than bundling its own copies.
  await build({ configFile: false, ...createHippyConfig({ platform, kind: 'vendor' }) });

  // Child bundles are discovered while the business bundle is transformed, so they can only be
  // built afterwards.
  const chunks = new Map();
  await build({ configFile: false, ...createHippyConfig({ platform, kind: 'index', chunks }) });
  for (const chunk of chunks.values()) {
    await build({ configFile: false, ...createHippyConfig({ platform, kind: 'chunk', chunk }) });
  }

  console.log(`${platform}: ${['vendor', 'index', ...chunks.keys()].join(', ')}`);
}

async function buildAll() {
  const started = Date.now();
  for (const platform of platforms) {
    await buildPlatform(platform);
  }
  console.log(`hippy vite build finished in ${Date.now() - started}ms\n`);
}

await buildAll();

if (watch) {
  // A full rebuild takes a couple of hundred milliseconds, so there is nothing to gain from
  // incremental rebuilds; re-running everything keeps the vendor/index/chunk order correct.
  let timer = null;
  let building = false;
  let queued = false;

  const rebuild = async () => {
    if (building) {
      queued = true;
      return;
    }
    building = true;
    try {
      await buildAll();
    } catch (err) {
      console.error(err);
    }
    building = false;
    if (queued) {
      queued = false;
      rebuild();
    }
  };

  fs.watch(path.join(demoDir, 'src'), { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(rebuild, 50);
  });
  console.log('watching src/ for changes; serve the output with `npx hippy-debug`');
}
