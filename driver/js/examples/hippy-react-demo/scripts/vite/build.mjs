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

import { buildHippy } from '@hippy/vite-plugin';
import hippyConfig from './hippy.config.mjs';

const args = process.argv.slice(2);
const platforms = args.filter(a => !a.startsWith('--'));
const sourcemap = args.includes('--sourcemap') ? true : undefined;

const { results, duration } = await buildHippy({
  ...hippyConfig,
  ...(platforms.length ? { platforms } : {}),
  ...(sourcemap === undefined ? {} : { sourcemap }),
});

for (const { platform, artifacts } of results) {
  console.log(`${platform}: ${artifacts.join(', ')}`);
}
console.log(`\nhippy vite build finished in ${duration}ms`);
