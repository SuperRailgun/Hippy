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
 * Build the native bundles described by `vite.config.mjs`.
 *
 * `vite build` cannot do this on its own: native loads a vendor bundle, then the business bundle,
 * then child bundles on demand, which is several passes rather than the one an app build runs.
 * The config is still the single source of aliases, defines and plugins.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hippyBuild } from '@hippy/vite-plugin';

const demoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const args = process.argv.slice(2);
const platforms = args.filter(arg => !arg.startsWith('--'));

const { results, duration } = await hippyBuild({
  root: demoDir,
  ...(platforms.length ? { platforms } : {}),
  ...(args.includes('--sourcemap') ? { sourcemap: true } : {}),
});

for (const { platform, artifacts } of results) {
  console.log(`${platform}: ${artifacts.join(', ')}`);
}
console.log(`\nhippy vite build finished in ${duration}ms`);
