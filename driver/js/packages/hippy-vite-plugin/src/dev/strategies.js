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

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { buildPlatform } from '../build.js';

/**
 * How the dev server reacts to a source change.
 *
 * Only `live-reload` is implemented. It is kept behind this interface because module-level HMR is
 * a different shape of answer -- a patch pushed over the socket instead of a rebuilt file plus a
 * reload -- and separating them now means the transport, the client and the file serving do not
 * have to change when one becomes available.
 *
 * On HMR specifically: webpack can hot-swap a module because its output keeps a module registry
 * (`__webpack_require__` over `installedModules`), so replacing one factory and re-running it is
 * meaningful. Rolldown scope-hoists a bundle into a single flat scope, so there is nothing to
 * replace at runtime. Rolldown does ship an experimental bundle-mode dev engine
 * (`rolldown/experimental`'s `dev()`/`DevEngine`, with a `DevRuntime` module registry and a
 * `{type: 'Patch', code, changedIds, seq}` update shape) which is the right foundation, but as of
 * rolldown 1.2.1 -- the version Vite 8.2 depends on -- driving it through the public API emits a
 * bundle with no dev runtime for either `iife` or `es` output, and every update comes back
 * `{type: 'Noop'}`. A `rolldown-hmr` strategy belongs here once that lands.
 *
 * @param {string} name
 * @param {{resolved: object, platform: string}} context
 */
export function createUpdateStrategy(name, context) {
  const factory = STRATEGIES[name];
  if (!factory) {
    throw new Error(`unknown dev update strategy ${JSON.stringify(name)}; `
      + `known strategies are ${Object.keys(STRATEGIES).join(', ')}`);
  }
  return factory(context);
}

/**
 * Rebuild the whole bundle, then ask the device to restart it.
 *
 * A full rebuild is fast enough (a couple of hundred milliseconds for the demo) that incremental
 * rebuilding buys little, and rebuilding everything keeps the vendor/index/chunk ordering correct
 * without tracking which artifact a changed file belongs to.
 */
function liveReloadStrategy({ resolved, platform }) {
  const bundleDir = path.join(resolved.outDir, platform);
  let currentHash = null;

  return {
    name: 'live-reload',
    get currentHash() {
      return currentHash;
    },
    async rebuild() {
      const result = await buildPlatform(resolved, platform);
      const hash = hashFiles(bundleDir);
      const unchanged = hash === currentHash;
      currentHash = hash;
      return { hash, unchanged, artifacts: result.artifacts };
    },
  };
}

const STRATEGIES = {
  'live-reload': liveReloadStrategy,
};

/**
 * Hash the built output so an edit that does not change the bundle (a comment, a reformat) is
 * reported as `still-ok` instead of restarting the app on the device.
 */
export function hashFiles(dir) {
  if (!fs.existsSync(dir)) return null;
  const hash = crypto.createHash('sha256');
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (!entry.name.endsWith('.map')) {
        // Source maps track the bundle exactly, so hashing them only adds noise.
        hash.update(entry.name).update(fs.readFileSync(full));
      }
    }
  };
  walk(dir);
  return hash.digest('hex').slice(0, 16);
}
