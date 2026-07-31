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

import { build } from 'vite';
import { createHippyConfig } from './hippy-vite.config.mjs';

const platforms = process.argv.slice(2);
if (!platforms.length) {
  console.error('usage: node ./scripts/vite/build.mjs <platform> [...platforms]');
  process.exit(1);
}

const started = Date.now();
for (const platform of platforms) {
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

  const built = ['vendor', 'index', ...[...chunks.keys()]];
  console.log(`${platform}: ${built.join(', ')}`);
}
console.log(`\nhippy vite build finished in ${Date.now() - started}ms`);
