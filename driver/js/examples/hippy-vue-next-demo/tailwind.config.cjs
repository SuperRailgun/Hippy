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

const plugin = require('tailwindcss/plugin');
const { hippyTailwindPreset, hippyTailwindUtilities } = require('@hippy/vite-plugin');

/**
 * Tailwind 3, because 4 builds its output out of `@layer`, `@property` and `@theme`, none of which
 * the Hippy runtime's style parser reads.
 *
 * The preset turns off every core plugin the engine has no equivalent for; the plugin adds back
 * the three display/position utilities native does accept and maps `line-clamp` onto
 * `numberOfLines`.
 */
module.exports = {
  presets: [hippyTailwindPreset()],
  plugins: [plugin(hippyTailwindUtilities)],
  content: ['./src/**/*.{vue,js,ts,jsx,tsx}'],
};
