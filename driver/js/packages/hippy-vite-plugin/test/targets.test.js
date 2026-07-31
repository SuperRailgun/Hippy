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

import assert from 'node:assert/strict';
import test from 'node:test';
import { platformSuffix, resolveAssetInlineLimit, resolveTarget } from '../src/targets.js';

test('an engine suffix does not change the bundle file name', () => {
  assert.equal(platformSuffix('android_hermes'), 'android');
  assert.equal(platformSuffix('ios_hermes'), 'ios');
  assert.equal(platformSuffix('ohos'), 'ohos');
});

test('Hermes downlevels further than the default engine on the same platform', () => {
  assert.equal(resolveTarget('android'), 'chrome57');
  assert.equal(resolveTarget('android_hermes'), 'chrome41');
});

test('an unknown platform is rejected with the known ones listed', () => {
  assert.throws(() => resolveTarget('windows'), /unknown Hippy platform/);
});

test('a per-platform target override wins', () => {
  assert.equal(resolveTarget('android', { android: 'chrome80' }), 'chrome80');
});

test('OpenHarmony never inlines assets, whatever the project asked for', () => {
  // A data: URL reaching an image component is validated as a local path by HippyImageAdapter,
  // which fails with ENAMETOOLONG and takes the app down.
  assert.equal(resolveAssetInlineLimit('ohos', 8192), 0);
  assert.equal(resolveAssetInlineLimit('ohos', 999999), 0);
});

test('platforms without a cap keep the configured limit', () => {
  assert.equal(resolveAssetInlineLimit('android', 8192), 8192);
  assert.equal(resolveAssetInlineLimit('ios', 4096), 4096);
});

test('the platform cap is a ceiling, not a replacement', () => {
  assert.equal(resolveAssetInlineLimit('android', 1024, { android: 4096 }), 1024);
  assert.equal(resolveAssetInlineLimit('android', 8192, { android: 4096 }), 4096);
});
