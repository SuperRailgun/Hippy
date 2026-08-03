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
 * Expand the CSS shorthands Hippy has no parser for.
 *
 * The runtime reads one value per property and hands it to native as-is, so `border: 1px solid red`
 * arrives as the string `"1px solid red"` and is dropped or misapplied. Every shorthand a
 * stylesheet can reasonably contain is therefore split into the longhands native understands.
 *
 * This matters most under Tailwind, whose utilities are shorthand-heavy (`flex`, `border`,
 * `bg-*`, `p-*`, `m-*`, `transform`), but nothing here is Tailwind-specific.
 */

/** A shorthand expansion: longhand property to value. Empty values are dropped by the caller. */
type Expansion = Record<string, string>;

const NAMED_COLORS = new Set([
  'transparent', 'currentcolor', 'aqua', 'black', 'blue', 'fuchsia', 'gray', 'grey', 'green',
  'lime', 'maroon', 'navy', 'olive', 'orange', 'purple', 'red', 'silver', 'teal', 'white',
  'yellow', 'aliceblue', 'antiquewhite', 'aquamarine', 'azure', 'beige', 'bisque', 'brown',
  'chartreuse', 'chocolate', 'coral', 'crimson', 'cyan', 'gold', 'indigo', 'ivory', 'khaki',
  'lavender', 'magenta', 'pink', 'plum', 'salmon', 'tan', 'thistle', 'tomato', 'violet', 'wheat',
]);

const HEX_RE = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const COLOR_FN_RE = /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i;
const LENGTH_RE = /^[+-]?(?:\d*\.)?\d+(?:rem|em|vh|vw|px|pt|%)?$/i;
const URL_RE = /url\((.*?)\)/i;
const IMPORTANT_RE = /\s+!important$/;

function isColor(value: string): boolean {
  const lower = value.toLowerCase();
  return NAMED_COLORS.has(lower) || HEX_RE.test(value) || COLOR_FN_RE.test(value)
    // `var(--tw-bg-opacity)` and friends: a custom property in a colour slot stays a colour.
    || lower.startsWith('var(');
}

function isLength(value: string): boolean {
  return LENGTH_RE.test(value);
}

/**
 * Split on whitespace that is not inside parentheses or a string.
 *
 * A naive split on spaces tears `calc(0.25rem * 2)` and `rgb(0 0 0 / 50%)` into pieces that mean
 * nothing, which is how a padding turns into `padding-top: calc(0.25rem;` — so depth is tracked
 * rather than the few known functions being special-cased.
 */
function splitValues(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let current = '';

  for (const char of value) {
    if (quote) {
      current += char;
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === '\'') {
      quote = char;
      current += char;
      continue;
    }
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;

    if (depth === 0 && /\s/.test(char)) {
      if (current) parts.push(current);
      current = '';
      continue;
    }
    current += char;
  }

  if (current) parts.push(current);
  return parts;
}

/** Split a function's arguments on the commas that are not nested inside another call. */
function splitArguments(args: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';

  for (const char of args) {
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if (char === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }

  const last = current.trim();
  if (last) parts.push(last);
  return parts.filter(Boolean);
}

/** Read `name(...)` calls off the front of a value, honouring nested parentheses. */
function readFunctions(value: string): { name: string; args: string }[] {
  const calls: { name: string; args: string }[] = [];
  const nameRe = /([\w-]+)\s*\(/g;

  let match = nameRe.exec(value);
  while (match) {
    let depth = 1;
    let index = nameRe.lastIndex;
    while (index < value.length && depth > 0) {
      if (value[index] === '(') depth += 1;
      else if (value[index] === ')') depth -= 1;
      index += 1;
    }
    if (depth !== 0) break;

    calls.push({ name: match[1]!, args: value.slice(nameRe.lastIndex, index - 1) });
    nameRe.lastIndex = index;
    match = nameRe.exec(value);
  }

  return calls;
}

function stripImportant(value: string): string {
  return value.trim().replace(IMPORTANT_RE, '');
}

/* --------------------------------------------------------------------------- flex */

const FLEX_KEYWORDS: Record<string, [string, string, string]> = {
  none: ['0', '0', 'auto'],
  auto: ['1', '1', 'auto'],
  initial: ['0', '1', 'auto'],
};

/**
 * `flex: 1 1 0%` is three properties to native.
 *
 * A bare number is left alone: the runtime's parser turns `flex: 1` into the number native wants,
 * and expanding it would triple the declaration for nothing.
 */
export function expandFlex(value: string): Expansion | null {
  const keyword = FLEX_KEYWORDS[value.toLowerCase()];
  const parts = keyword ?? splitValues(value);
  if (parts.length < 2) return null;

  const [grow, second, third] = parts;
  // `flex: <grow> <basis>` when the second value carries a unit, `<grow> <shrink>` otherwise.
  const shrink = third !== undefined || /^\d*\.?\d+$/.test(second ?? '') ? second : '1';
  const basis = third ?? (shrink === second ? undefined : second);

  return {
    'flex-grow': grow ?? '',
    'flex-shrink': shrink ?? '',
    // `0%` is a percentage of nothing on a node with no layout box; native wants a plain 0.
    'flex-basis': basis === '0%' ? '0' : (basis ?? ''),
  };
}

/* -------------------------------------------------------------------- margin/padding */

/** `margin: 2px 4px` is four properties to native; a single value is already understood. */
export function expandDirectional(prefix: string, value: string): Expansion | null {
  const parts = splitValues(value);
  if (parts.length < 2 || parts.length > 4) return null;

  const [top, right = top, bottom = top, left = right] = parts;
  return {
    [`${prefix}-top`]: top ?? '',
    [`${prefix}-right`]: right ?? '',
    [`${prefix}-bottom`]: bottom ?? '',
    [`${prefix}-left`]: left ?? '',
  };
}

/* ------------------------------------------------------------------------- border */

const BORDER_STYLES = /^(?:none|hidden|dotted|dashed|solid|double|groove|ridge|inset|outset)$/i;
const BORDER_WIDTHS = /^(?:thin|medium|thick)$/i;

/** `border: 1px solid red`, optionally for one side. */
export function expandBorder(value: string, side = ''): Expansion | null {
  const parts = splitValues(value);
  if (!parts.length || parts.length > 3) return null;
  if (parts.length === 1 && /^(?:inherit|initial|unset)$/i.test(parts[0]!)) return null;

  const result: Expansion = { width: '', style: '', color: '' };
  for (const part of parts) {
    if (BORDER_WIDTHS.test(part) || isLength(part)) result.width ||= part;
    else if (BORDER_STYLES.test(part)) result.style ||= part;
    else if (isColor(part)) result.color ||= part;
  }

  const prefix = side ? `border-${side}` : 'border';
  return {
    [`${prefix}-width`]: result.width!,
    [`${prefix}-style`]: result.style!,
    [`${prefix}-color`]: result.color!,
  };
}

/* --------------------------------------------------------------------- background */

const BG_ATTACHMENT = /^(?:fixed|local|scroll)$/i;
const BG_CLIP = /^(?:border-box|padding-box|content-box)$/i;
const BG_REPEAT = /^(?:repeat|no-repeat|repeat-x|repeat-y|space|round)$/i;
const BG_SIZE = /^(?:cover|contain)$/i;

/** `background: #fff url(a.png) no-repeat` — native only reads the pieces. */
export function expandBackground(value: string): Expansion | null {
  const parts = splitValues(value);
  if (!parts.length) return null;
  if (parts.length === 1 && /^(?:inherit|initial|unset)$/i.test(parts[0]!)) return null;

  const result: Expansion = {
    attachment: '', clip: '', image: '', repeat: '', color: '', size: '',
  };

  for (const part of parts) {
    if (BG_ATTACHMENT.test(part)) result.attachment ||= part;
    else if (BG_CLIP.test(part)) result.clip ||= part;
    else if (URL_RE.test(part) || part.toLowerCase().startsWith('linear-gradient')) result.image ||= part;
    else if (BG_REPEAT.test(part)) result.repeat ||= part;
    else if (BG_SIZE.test(part)) result.size ||= part;
    else if (isColor(part)) result.color ||= part;
  }

  return Object.fromEntries(
    Object.entries(result).map(([key, slot]) => [`background-${key}`, slot]),
  );
}

const BG_POSITION_KEYWORD = /^(?:top|bottom|left|right|center)$/i;

/**
 * `background-position: 24% 70%` — only the two-value numeric form survives.
 *
 * A keyword position crashes `HippyImageAdapter` on iOS rather than being ignored, so anything
 * that is not a bare offset is dropped instead of forwarded.
 */
export function expandBackgroundPosition(value: string): Expansion | null {
  const parts = splitValues(value).map(part => (BG_POSITION_KEYWORD.test(part) ? '' : part));
  if (parts.length !== 2) return null;

  return {
    'background-position-x': parts[0]!,
    'background-position-y': parts[1]!,
  };
}

/* ---------------------------------------------------------------------- transform */

const TRANSFORM_AXIS_RE = /X|Y|Z|3d/;

/**
 * Rewrite every transform into the single-argument functions the runtime's parser reads.
 *
 * `translate(1px, 2px)` becomes `translateX(1px) translateY(2px)`; a function that is already
 * single-argument is left as it is.
 */
export function expandTransform(value: string): Expansion | null {
  if (/^(?:inherit|initial|unset|none)$/i.test(value.trim())) return null;

  const parts: string[] = [];
  for (const { name, args } of readFunctions(value)) {
    const values = splitArguments(args);

    if (values.length <= 1) {
      parts.push(`${name}(${values[0] ?? ''})`);
    } else if (values.length <= 3) {
      // `rotate3d(x, y, z, angle)` has no native equivalent, so four values are dropped.
      const base = name.replace(TRANSFORM_AXIS_RE, '');
      const axes = ['X', 'Y', 'Z'];
      values.forEach((axisValue, index) => parts.push(`${base}${axes[index]}(${axisValue})`));
    }
  }

  return parts.length ? { transform: parts.join(' ') } : null;
}

/* ------------------------------------------------------------------------ dispatch */

const EXPANDERS: Record<string, (value: string) => Expansion | null> = {
  flex: expandFlex,
  margin: value => expandDirectional('margin', value),
  padding: value => expandDirectional('padding', value),
  border: value => expandBorder(value),
  'border-top': value => expandBorder(value, 'top'),
  'border-right': value => expandBorder(value, 'right'),
  'border-bottom': value => expandBorder(value, 'bottom'),
  'border-left': value => expandBorder(value, 'left'),
  background: expandBackground,
  'background-position': expandBackgroundPosition,
  transform: expandTransform,
};

/** Expand one declaration, or return `null` when it is not a shorthand we split. */
export function expandShorthand(property: string, value: string): Expansion | null {
  const expander = EXPANDERS[property.toLowerCase()];
  if (!expander) return null;

  const expanded = expander(stripImportant(value));
  if (!expanded) return null;

  const kept = Object.entries(expanded).filter(([, slot]) => slot !== '');
  return kept.length ? Object.fromEntries(kept) : null;
}
