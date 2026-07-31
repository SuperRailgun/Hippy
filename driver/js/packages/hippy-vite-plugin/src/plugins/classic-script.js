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
 * Fail the build if ESM syntax or a browser-only global survives into the output.
 *
 * The engines evaluate bundles as classic scripts and expose neither `window` nor `document`, so
 * either mistake surfaces as a crash on device rather than a build error. Catching it here keeps
 * the failure at build time, where it names the file.
 *
 * @param {object} [options]
 * @param {boolean} [options.checkBrowserGlobals] also reject bare `window`/`document` references
 */
export function hippyAssertClassicScript({ checkBrowserGlobals = false } = {}) {
  const esmSyntax = /^\s*(?:import\s|export\s|export\{|import\{)/m;
  const browserGlobal = /(?<![.\w$])(?:window|document)(?![\w$])/;

  return {
    name: 'hippy:assert-classic-script',
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const [fileName, chunk] of Object.entries(bundle)) {
        if (chunk.type !== 'chunk') continue;

        const esm = esmSyntax.exec(chunk.code);
        if (esm) {
          this.error(`${fileName} still contains ESM syntax (${JSON.stringify(esm[0].trim())}); `
            + 'Hippy engines can only evaluate classic scripts.');
        }

        if (checkBrowserGlobals && browserGlobal.test(chunk.code)) {
          this.warn(`${fileName} references a browser global (window/document), which does not `
            + 'exist on the Hippy engines.');
        }
      }
    },
  };
}
