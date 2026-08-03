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
 * A Tailwind preset for Hippy.
 *
 * Most of Tailwind describes a document: floats, grid, cursors, filters, scroll behaviour. Hippy
 * has none of that — it lays out flexbox nodes and hands a fixed set of properties to native — so
 * a utility for something the engine cannot do is not merely inert, it is a rule the runtime's
 * selector matcher walks on every node for nothing.
 *
 * This preset turns off everything the engine has no equivalent for and adds back the handful of
 * utilities it does understand but Tailwind spells differently. Use it through Tailwind's own
 * `presets`, so a project keeps its own theme and `content`:
 *
 * ```js
 * // tailwind.config.js
 * const { hippyTailwindPreset } = require('@hippy/vite-plugin');
 *
 * module.exports = {
 *   presets: [hippyTailwindPreset()],
 *   content: ['./src/**\/*.{vue,ts,tsx}'],
 * };
 * ```
 *
 * Tailwind 3 only: version 4 builds its output out of `@layer`, `@property` and `@theme`, none of
 * which the runtime's parser reads.
 */

export interface HippyTailwindPresetOptions {
  /**
   * Core plugins to turn back on (or off) over the defaults below, by Tailwind's own names.
   *
   * Reach for this when native has grown support for something, rather than forking the preset.
   */
  corePlugins?: Record<string, boolean>;
}

/**
 * The core plugins Hippy has an equivalent for. Everything absent from this list is turned off.
 *
 * Grouped roughly the way the runtime groups them: box model, flexbox, text, and the few paint
 * properties native reads.
 */
const ENABLED_CORE_PLUGINS = [
  // Box model
  'margin', 'padding', 'width', 'maxWidth', 'height', 'maxHeight', 'inset', 'zIndex', 'overflow',
  // Flexbox — the only layout the engine has
  'flex', 'flexGrow', 'flexShrink', 'flexBasis', 'flexDirection', 'flexWrap',
  'alignItems', 'alignSelf', 'justifyContent',
  // Borders and background
  'borderRadius', 'borderWidth', 'borderStyle', 'borderColor', 'backgroundColor',
  // Text
  'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'textAlign',
  'textColor', 'textOpacity',
  // Paint
  'opacity',
];

/**
 * Every core plugin Tailwind 3 ships, so the ones Hippy cannot do are turned off by name rather
 * than by relying on a default that a minor release could change.
 */
const ALL_CORE_PLUGINS = [
  'accessibility', 'alignContent', 'alignItems', 'alignSelf', 'animation', 'appearance',
  'aspectRatio', 'backdropBlur', 'backdropBrightness', 'backdropContrast', 'backdropFilter',
  'backdropGrayscale', 'backdropHueRotate', 'backdropInvert', 'backdropOpacity',
  'backdropSaturate', 'backdropSepia', 'backgroundAttachment', 'backgroundBlendMode',
  'backgroundClip', 'backgroundColor', 'backgroundImage', 'backgroundOpacity', 'backgroundOrigin',
  'backgroundPosition', 'backgroundRepeat', 'backgroundSize', 'blur', 'borderCollapse',
  'borderColor', 'borderOpacity', 'borderRadius', 'borderSpacing', 'borderStyle', 'borderWidth',
  'boxDecorationBreak', 'boxShadow', 'boxShadowColor', 'boxSizing', 'breakAfter', 'breakBefore',
  'breakInside', 'brightness', 'captionSide', 'caretColor', 'clear', 'columns', 'contain',
  'container', 'content', 'contrast', 'cursor', 'darkVariants', 'display', 'divideColor',
  'divideOpacity', 'divideStyle', 'divideWidth', 'dropShadow', 'fill', 'filter', 'flex',
  'flexBasis', 'flexDirection', 'flexGrow', 'flexShrink', 'flexWrap', 'float', 'fontFamily',
  'fontSize', 'fontSmoothing', 'fontStyle', 'fontVariantNumeric', 'fontWeight',
  'forcedColorAdjust', 'gap', 'gradientColorStops', 'grayscale', 'gridAutoColumns', 'gridAutoFlow',
  'gridAutoRows', 'gridColumn', 'gridColumnEnd', 'gridColumnStart', 'gridRow', 'gridRowEnd',
  'gridRowStart', 'gridTemplateColumns', 'gridTemplateRows', 'height', 'hueRotate', 'hyphens',
  'inset', 'invert', 'isolation', 'justifyContent', 'justifyItems', 'justifySelf',
  'letterSpacing', 'lineClamp', 'lineHeight', 'listStyleImage', 'listStylePosition',
  'listStyleType', 'margin', 'maxHeight', 'maxWidth', 'minHeight', 'minWidth', 'mixBlendMode',
  'objectFit', 'objectPosition', 'opacity', 'order', 'outlineColor', 'outlineOffset',
  'outlineStyle', 'outlineWidth', 'overflow', 'overscrollBehavior', 'padding', 'placeContent',
  'placeItems', 'placeSelf', 'placeholderColor', 'placeholderOpacity', 'pointerEvents', 'position',
  'preflight', 'resize', 'ringColor', 'ringOffsetColor', 'ringOffsetWidth', 'ringOpacity',
  'ringWidth', 'rotate', 'saturate', 'scale', 'scrollBehavior', 'scrollMargin', 'scrollPadding',
  'scrollSnapAlign', 'scrollSnapStop', 'scrollSnapType', 'sepia', 'size', 'skew', 'space',
  'stroke', 'strokeWidth', 'tableLayout', 'textAlign', 'textColor', 'textDecoration',
  'textDecorationColor', 'textDecorationStyle', 'textDecorationThickness', 'textIndent',
  'textOpacity', 'textOverflow', 'textTransform', 'textUnderlineOffset', 'textWrap',
  'touchAction', 'transform', 'transformOrigin', 'transitionDelay', 'transitionDuration',
  'transitionProperty', 'transitionTimingFunction', 'translate', 'userSelect', 'verticalAlign',
  'visibility', 'whitespace', 'width', 'willChange', 'wordBreak', 'zIndex',
];

/** Build the `corePlugins` map: everything off except what the runtime can apply. */
function resolveCorePlugins(overrides: Record<string, boolean> = {}): Record<string, boolean> {
  const enabled = new Set(ENABLED_CORE_PLUGINS);
  const corePlugins: Record<string, boolean> = {};

  for (const name of ALL_CORE_PLUGINS) corePlugins[name] = enabled.has(name);
  return { ...corePlugins, ...overrides };
}

/** The preset itself, as a plain Tailwind config object. */
export function hippyTailwindPreset(options: HippyTailwindPresetOptions = {}): Record<string, unknown> {
  return {
    // There is no media query on a device, so a dark variant would only ever emit dead rules.
    darkMode: false as unknown as string,
    corePlugins: resolveCorePlugins(options.corePlugins),
    experimental: {
      // Without this Tailwind declares its variables on `*, ::before, ::after`, three selectors
      // the runtime would match against every node in the tree.
      optimizeUniversalDefaults: true,
    },
  };
}

/**
 * The utilities the preset adds back, as a Tailwind plugin.
 *
 * Kept separate because Tailwind's `plugin()` has to be called with Tailwind's own copy, and a
 * preset object cannot do that lazily. Spread it into a project's `plugins`:
 *
 * ```js
 * const { hippyTailwindPreset, hippyTailwindUtilities } = require('@hippy/vite-plugin');
 * const plugin = require('tailwindcss/plugin');
 *
 * module.exports = {
 *   presets: [hippyTailwindPreset()],
 *   plugins: [plugin(hippyTailwindUtilities)],
 * };
 * ```
 */
export function hippyTailwindUtilities({ addUtilities, matchUtilities, theme }: {
  addUtilities: (utilities: Record<string, Record<string, string>>) => void;
  matchUtilities: (
    utilities: Record<string, (value: string) => Record<string, string>>,
    options?: { values?: unknown },
  ) => void;
  theme: (path: string) => unknown;
}): void {
  addUtilities({
    // `display` and `position` are off wholesale; these three are what native accepts.
    '.flex': { display: 'flex' },
    '.absolute': { position: 'absolute' },
    '.relative': { position: 'relative' },
  });

  // Native truncates by node count, not by line box, so the property has a different name.
  matchUtilities(
    { 'line-clamp': (value: string) => ({ numberOfLines: value }) },
    { values: theme('lineClamp') },
  );
}
