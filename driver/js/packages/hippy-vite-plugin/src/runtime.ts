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
 * Names and expressions shared between the build-time plugins and the code they inject.
 *
 * Hippy's engines expose neither `window` nor `globalThis`. Native does publish a `global`
 * binding, but a bundle cannot rely on being able to assign through it from strict-mode code, so
 * `(0, eval)('this')` -- an indirect eval, evaluated in global scope -- is used to reach the real
 * global object. This is the same expression the webpack configs pass as `output.globalObject`.
 */
export const GLOBAL_THIS_EXPR = '(0,eval)("this")';

/** Registry the vendor bundle publishes its shared packages on. */
export const DEFAULT_VENDOR_GLOBAL = 'hippyVendor';

/** Registry the shared bundle publishes extracted modules on. */
export const DEFAULT_SHARED_GLOBAL = 'hippyShared';

/** Registry child bundles publish their namespace on. */
export const CHUNK_REGISTRY = '__hippyChunkRegistry__';

/** In-flight child bundle loads, so concurrent imports of one chunk share a single fetch. */
export const CHUNK_PENDING = '__hippyChunkPending__';

/** Global the dev client installs so a bundle can be told to reload or patch itself. */
export const DEV_CLIENT_GLOBAL = '__hippyDevClient__';

/** Global the Rolldown dev runtime installs; HMR patches call into it by this name. */
export const ROLLDOWN_RUNTIME_GLOBAL = '__rolldown_runtime__';
