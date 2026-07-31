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

const demoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const pkg = JSON.parse(fs.readFileSync(path.join(demoDir, 'package.json'), 'utf8'));

function resolveAliases() {
  const aliases = {
    // Hippy only needs the runtime build of Vue.
    vue: path.resolve(demoDir, 'node_modules/vue/dist/vue.runtime.esm-bundler.js'),
    src: path.resolve(demoDir, 'src'),
  };

  // Prefer locally built packages when present, matching the webpack configs.
  const hippyVueNextPath = path.resolve(demoDir, '../../packages/hippy-vue-next/dist');
  if (fs.existsSync(path.resolve(hippyVueNextPath, 'index.js'))) {
    aliases['@hippy/vue-next'] = hippyVueNextPath;
  }

  const runtimeCorePath = path.resolve(
    demoDir,
    '../../packages/hippy-vue-next/node_modules/@vue/runtime-core',
  );
  if (fs.existsSync(path.resolve(runtimeCorePath, 'index.js'))) {
    aliases['@vue/runtime-core'] = runtimeCorePath;
  }

  return aliases;
}

/** @type {import('@hippy/vite-plugin').HippyOptions} */
export default {
  root: demoDir,
  framework: 'vue-next',
  entry: pkg.nativeMain,
  platforms: ['android', 'ios', 'ohos'],
  alias: resolveAliases(),
  define: {
    __VUE_PROD_DEVTOOLS__: false,
  },
};
