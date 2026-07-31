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

import { HIPPY_GLOBAL_DISPOSE_STYLE_NAME, HIPPY_GLOBAL_STYLE_NAME } from '../plugins/css.ts';
import { renderBundledShims } from './bundled.ts';
import { SYSTEMJS_RUNTIME } from './systemjs.ts';

export interface IndexBundleOptions {
  /** App name native looks up in `Hippy.register`. */
  bundleName: string;
  /** Absolute URL of the business entry, as served by the Vite dev server. */
  entryUrl: string;
  /** Origin the loader resolves root-relative module ids against. */
  baseUrl: string;
  platform: string;
  env?: Record<string, unknown>;
  /**
   * When true, include shims the Vite bundled-dev client expects (`location`, `document`, and a
   * WebSocket MessageEvent normaliser). Bundled mode is the default for `hippy()`.
   */
  bundled?: boolean;
}

/**
 * The bundle the device loads once, which then pulls the app in over HTTP.
 *
 * Under Vite's experimental bundled-dev mode the entry URL is a single pre-bundled chunk
 * (`/assets/<entry>.js`) rather than the raw source module; the loader and registration below are
 * the same either way.
 *
 * `Hippy.register.regist` is taken over deliberately. Native calls into the registration below as
 * soon as this script has been evaluated, but the app's own `regist` call only happens later, when
 * the entry has finished loading over HTTP. By then native has moved on, so the second registration
 * would never be invoked; replacing it with a call that replays the stored `superProps` is what
 * lets the app start unmodified.
 */
export function renderIndexBundle({
  bundleName,
  entryUrl,
  baseUrl,
  platform,
  env = {},
  bundled = true,
}: IndexBundleOptions): string {
  return `${SYSTEMJS_RUNTIME}
${renderBanner({ baseUrl, platform, env })}
${bundled ? renderBundledShims() : ''}
(function () {
  var global = (0,eval)("this");
  var superProps = null;
  var register = global.Hippy.register;
  var regist = register.regist;

  register.regist = function (name, callback) {
    if (callback) callback(superProps);
  };

  regist.call(register, ${JSON.stringify(bundleName)}, function (props) {
    superProps = props;
    global.System['import'](${JSON.stringify(entryUrl)}).catch(function (error) {
      console.error('[hippy-vite] failed to load ' + ${JSON.stringify(entryUrl)}, error && error.stack || error);
    });
  });
})();
`;
}

/**
 * Globals every module can count on: the platform define, and the pair of style lists
 * `@hippy/vue-next` drains when it rebuilds its selector map.
 */
export function renderBanner({
  baseUrl,
  platform,
  env = {},
}: {
  baseUrl: string;
  platform: string;
  env?: Record<string, unknown>;
}): string {
  return `(function () {
  var global = (0,eval)("this");
  global.__PLATFORM__ = ${JSON.stringify(platform)};
  global.__HIPPY_VITE_BASE_URL__ = ${JSON.stringify(baseUrl)};
  global.__HIPPY_VITE_ENV__ = ${JSON.stringify(env)};

  global.__insertHippyStyle = function (rules, hash) {
    if (!global['${HIPPY_GLOBAL_STYLE_NAME}']) global['${HIPPY_GLOBAL_STYLE_NAME}'] = [];
    global['${HIPPY_GLOBAL_STYLE_NAME}'] = global['${HIPPY_GLOBAL_STYLE_NAME}']
      .concat(typeof rules === 'string' ? JSON.parse(rules) : rules);
  };

  global.__removeHippyStyle = function (hash) {
    if (!hash) return;
    if (!global['${HIPPY_GLOBAL_DISPOSE_STYLE_NAME}']) global['${HIPPY_GLOBAL_DISPOSE_STYLE_NAME}'] = [];
    global['${HIPPY_GLOBAL_DISPOSE_STYLE_NAME}'] = global['${HIPPY_GLOBAL_DISPOSE_STYLE_NAME}'].concat(hash);
  };
})();
`;
}
