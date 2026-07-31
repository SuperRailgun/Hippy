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

import { createHippyDevServer } from '@hippy/vite-plugin/dev';
import hippyConfig from './hippy.config.mjs';

const args = process.argv.slice(2);
const platform = args.find(a => !a.startsWith('--')) ?? 'android';
// Module-level HMR keeps component state across an edit; live reload restarts the app.
const strategy = args.includes('--hmr') ? 'rolldown-hmr' : 'live-reload';

const server = await createHippyDevServer({
  ...hippyConfig,
  platform,
  strategy,
  host: process.env.DEV_HOST ?? '127.0.0.1',
  port: Number(process.env.DEV_PORT ?? 38989),
});

const { hash } = await server.rebuild({ initial: true });
server.watch();

console.log(`hippy vite dev server: ${server.url}`);
console.log(`  platform  ${server.platform}`);
console.log(`  strategy  ${server.strategy}`);
console.log(`  bundle    ${server.url}/${server.bundleName}`);
console.log(`  hash      ${hash}`);
console.log('watching src/ for changes');

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    await server.close();
    process.exit(0);
  });
}
