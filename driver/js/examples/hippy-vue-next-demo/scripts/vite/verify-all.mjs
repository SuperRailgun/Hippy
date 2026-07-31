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

/**
 * Run `verify-bundle.mjs` over every built platform, and over the webpack output too when it is
 * present so the two pipelines can be compared side by side.
 *
 * Usage: node ./scripts/vite/verify-all.mjs <platform> [...platforms]
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const demoDir = path.resolve(scriptDir, '../..');
const verifier = path.join(scriptDir, 'verify-bundle.mjs');

const platforms = process.argv.slice(2);
if (!platforms.length) {
  console.error('usage: node ./scripts/vite/verify-all.mjs <platform> [...platforms]');
  process.exit(1);
}

let failed = false;
for (const outDir of ['dist', 'dist-vite']) {
  for (const platform of platforms) {
    const suffix = platform.split('_')[0];
    const dir = path.join(demoDir, outDir, platform);
    const vendor = path.join(dir, `vendor.${suffix}.js`);
    const index = path.join(dir, `index.${suffix}.js`);
    if (!fs.existsSync(vendor) || !fs.existsSync(index)) continue;

    console.log(`\n### ${outDir === 'dist' ? 'webpack' : 'vite'} / ${platform}`);
    const result = spawnSync(process.execPath, [verifier, vendor, index], { stdio: 'inherit' });
    if (result.status !== 0) failed = true;
  }
}

process.exit(failed ? 1 : 0);
