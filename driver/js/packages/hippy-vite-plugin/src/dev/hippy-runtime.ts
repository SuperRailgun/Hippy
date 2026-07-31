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
import { GLOBAL_THIS_EXPR, ROLLDOWN_RUNTIME_GLOBAL } from '../runtime.ts';

/**
 * Rolldown's dev runtime, retargeted at Hippy.
 *
 * `experimental.devMode` makes Rolldown emit a bundle whose modules are registered with a runtime
 * object rather than scope-hoisted into one flat scope, which is what makes patching a single
 * module possible at all. The runtime it injects by default is browser-only: it reaches for
 * `document.createElement('script')`, `crypto.randomUUID()`, `globalThis`, `location.reload()` and
 * a hardcoded `ws://localhost:3000`, none of which exist on the Hippy engines.
 *
 * `devMode.implement` takes the runtime as source text, so the module-graph half can be kept and
 * only the transport replaced. This composes:
 *
 *  - `rolldown/experimental/runtime`, minus its first line -- the base `DevRuntime` class and the
 *    module registry. Rolldown's own `getDefaultDevRuntime` strips that helper import the same
 *    way, because the string is injected into a bundle rather than imported as a module.
 *  - the transport below, which owns the client id and does nothing else. Patch delivery is left
 *    to `@hippy/vite-plugin`'s dev client, which already holds a socket to the dev server and
 *    applies a patch with indirect `eval` so it runs in the scope this runtime lives in.
 *
 * The client id matters: the dev engine keys its per-client record of shipped modules on it, and
 * hands back `{type: 'Noop'}` for a client it has never seen. The default runtime generates a UUID
 * the server cannot know in advance, which is why patches never arrive with it.
 */
export function createHippyDevRuntime(): string {
  const base = readBaseRuntime();

  return `${base}
var __hippyGlobal = ${GLOBAL_THIS_EXPR};

/** Minimal import.meta.hot, enough for a module to accept its own updates. */
var HippyModuleHotContext = class {
  constructor(moduleId, devRuntime) {
    this.moduleId = moduleId;
    this.devRuntime = devRuntime;
    this.acceptCallbacks = [];
  }
  accept() {
    var args = Array.prototype.slice.call(arguments);
    if (args.length === 1 && typeof args[0] === 'function') {
      this.acceptCallbacks.push({ deps: [this.moduleId], fn: args[0] });
    }
  }
  invalidate() {
    if (__hippyGlobal.${DEV_CLIENT_INVALIDATE}) __hippyGlobal.${DEV_CLIENT_INVALIDATE}(this.moduleId);
  }
};

var HippyDevRuntime = class extends DevRuntime {
  constructor(clientId) {
    super(clientId);
    this.moduleHotContexts = new Map();
  }
  createModuleHotContext(moduleId) {
    var context = new HippyModuleHotContext(moduleId, this);
    this.moduleHotContexts.set(moduleId, context);
    return context;
  }
};

// Stable per-boot id. There is no crypto.randomUUID on these engines, and the value only has to
// be unique among the clients one dev server is talking to.
var __hippyClientId = 'hippy-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
__hippyGlobal.${ROLLDOWN_RUNTIME_GLOBAL} = __hippyGlobal.${ROLLDOWN_RUNTIME_GLOBAL}
  || new HippyDevRuntime(__hippyClientId);
`;
}

const DEV_CLIENT_INVALIDATE = '__hippyDevInvalidate__';

/**
 * Read the base runtime the same way Rolldown does, minus its helper import line.
 *
 * Resolved through `import.meta.resolve` so it tracks whichever rolldown the installed Vite
 * depends on, rather than a path that would silently rot.
 */
function readBaseRuntime(): string {
  let entryPath: string;
  try {
    entryPath = new URL(import.meta.resolve('rolldown/experimental/runtime')).pathname;
  } catch (err) {
    throw new Error('@hippy/vite-plugin: cannot locate `rolldown/experimental/runtime`; '
      + `HMR needs a rolldown that exposes it (${(err as Error).message})`);
  }

  const source = fs.readFileSync(entryPath, 'utf8');
  const firstLineEnd = source.indexOf('\n');
  if (!source.startsWith('import ') || firstLineEnd === -1) {
    throw new Error('@hippy/vite-plugin: the rolldown dev runtime no longer starts with a helper '
      + 'import; its shape has changed and the HMR strategy needs updating');
  }
  return source.slice(firstLineEnd + 1);
}

export { DEV_CLIENT_INVALIDATE };
