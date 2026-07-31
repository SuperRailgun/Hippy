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
 * Check that a bundle's source map still resolves back to the original sources.
 *
 * Two of the plugins rewrite code after Vite has produced it: `hippy:unicode-escape` widens every
 * non-ASCII character to six columns, and `hippy:dynamic-import` replaces `import()` calls and
 * prepends a runtime. Either would silently shift every mapping after it if it did not carry the
 * mappings forward, and the symptom would only appear as wrong line numbers in a debugger.
 *
 * So rather than checking that a `.map` file exists, this resolves specific generated positions
 * back to the file and line they came from.
 *
 * Usage: node ./scripts/vite/verify-sourcemap.mjs <bundle.js>
 */

import fs from 'node:fs';
import path from 'node:path';
import { SourceMapConsumer } from 'source-map';

const bundlePath = process.argv[2];
if (!bundlePath) {
  console.error('usage: node ./scripts/vite/verify-sourcemap.mjs <bundle.js>');
  process.exit(1);
}

const code = fs.readFileSync(bundlePath, 'utf8');
const mapPath = `${bundlePath}.map`;
if (!fs.existsSync(mapPath)) {
  console.error(`no source map next to ${bundlePath}; build with --sourcemap`);
  process.exit(1);
}

const rawMap = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
const consumer = await new SourceMapConsumer(rawMap);

/** Convert a character offset in the bundle into a 1-based line / 0-based column. */
function positionOf(offset) {
  const before = code.slice(0, offset);
  const line = before.split('\n').length;
  const column = offset - (before.lastIndexOf('\n') + 1);
  return { line, column };
}

const results = [];

function check(label, offset, expect) {
  if (offset < 0) {
    results.push({ label, ok: false, detail: 'pattern not found in bundle' });
    return;
  }
  const original = consumer.originalPositionFor(positionOf(offset));
  if (!original.source) {
    results.push({ label, ok: false, detail: 'no mapping for this position' });
    return;
  }
  const source = original.source.replace(/^.*\/src\//, 'src/');
  const ok = source.includes(expect);
  results.push({
    label,
    ok,
    detail: `${source}:${original.line}${ok ? '' : ` (expected to contain ${expect})`}`,
  });
}

// A string that only exists after `hippy:unicode-escape` rewrote it. If that plugin dropped the
// mappings, this position would resolve to the wrong file or to nothing at all.
const escaped = '\\u70b9\\u6211\\u5f02\\u6b65\\u52a0\\u8f7d'; // 点我异步加载
check('escaped non-ASCII string maps back', code.indexOf(escaped), 'DyanmicImport');

// The call `hippy:dynamic-import` substituted for `import(...)`. Minification renames the helper
// and may requote the literal, so match the chunk name with whichever quote survived.
const chunkNameMatch = /["'`]asyncComponentFromLocal["'`]/.exec(code);
check('rewritten dynamic import maps back', chunkNameMatch ? chunkNameMatch.index : -1, 'DyanmicImport');

// A plain identifier untouched by any custom plugin, as a control.
check('untouched code maps back', code.indexOf('uncaughtException'), 'main.js');

// Every source referenced by the map should be a file that exists, so a debugger can fetch it.
const bundleDir = path.dirname(path.resolve(bundlePath));
const missing = rawMap.sources
  .filter(s => !s.includes('node_modules') && !s.includes('\0') && !s.startsWith('rolldown:'))
  .map(s => path.resolve(bundleDir, s))
  .filter(s => !fs.existsSync(s));
results.push({
  label: 'all referenced sources exist on disk',
  ok: missing.length === 0,
  detail: missing.length ? `${missing.length} missing, e.g. ${missing[0]}` : `${rawMap.sources.length} sources`,
});

results.push({
  label: 'map embeds sourcesContent',
  ok: Array.isArray(rawMap.sourcesContent) && rawMap.sourcesContent.some(Boolean),
  detail: `${(rawMap.sourcesContent ?? []).filter(Boolean).length} entries`,
});

console.log(`\n=== source map: ${path.basename(bundlePath)} ===`);
for (const { label, ok, detail } of results) {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  -- ${detail}` : ''}`);
}

consumer.destroy();
process.exit(results.every(r => r.ok) ? 0 : 1);
