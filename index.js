'use strict'
const dc = require('node:diagnostics_channel')
const { context, trace, SpanKind, SpanStatusCode, propagation, diag } = require('@opentelemetry/api')
const { getRPCMetadata, RPCType } = require('@opentelemetry/core')
const {
  ATTR_HTTP_ROUTE,
  ATTR_HTTP_RESPONSE_STATUS_CODE,
  ATTR_HTTP_REQUEST_METHOD,
  ATTR_URL_PATH
} = require('@opentelemetry/semantic-conventions')
const { InstrumentationBase } = require('@opentelemetry/instrumentation')

const {
  version: PACKAGE_VERSION,
  name: PACKAGE_NAME
} = require('./package.json')

// Constants
const SUPPORTED_VERSIONS = '>=4.0.0 <6'
const FASTIFY_HOOKS = [
  'onRequest',
  'preParsing',
  'preValidation',
  'preHandler',
  'preSerialization',
  'onSend',
  'onResponse',
  'onError'
]
const ATTRIBUTE_NAMES = {
  HOOK_NAME: 'hook.name',
  FASTIFY_TYPE: 'fastify.type',
  HOOK_CALLBACK_NAME: 'hook.callback.name',
  ROOT: 'fastify.root'
}
const HOOK_TYPES = {
  ROUTE: 'route-hook',
  INSTANCE: 'hook',
  HANDLER: 'request-handler'
}
const ANONYMOUS_FUNCTION_NAME = 'anonymous'
const ABSOLUTE_FORM_ORIGIN_REGEXP = /^https?:\/\/[^/?#]*/i

// Symbols
const kInstrumentation = Symbol('fastify otel instance')
const kRequestSpan = Symbol('fastify otel request spans')
const kRequestContext = Symbol('fastify otel request context')
const kErrorStatusSet = Symbol('fastify otel error status set')
const kAddHookOriginal = Symbol('fastify otel addhook original')
const kSetNotFoundOriginal = Symbol('fastify otel setnotfound original')
const kIgnorePaths = Symbol('fastify otel ignore path')
const kRecordExceptions = Symbol('fastify otel record exceptions')
const kInstrumentHooks = Symbol('fastify otel instrument hooks')
const kInstrumentHandler = Symbol('fastify otel instrument handler')
const kRecordedErrors = Symbol('fastify otel recorded errors')
const kPendingSpanError = Symbol('fastify otel pending span error')

function isRouteOtelDisabled (config) {
  return config?.otel === false
}

function normalizeInstrumentHooks (value, { strict = false, logger = null } = {}) {
  if (value === true || value === undefined) {
    return { mode: 'all' }
  }

  if (value === false) {
    return { mode: 'none' }
  }

  if (!Array.isArray(value)) {
    if (strict) {
      throw new TypeError('instrumentHooks must be a boolean or an array of hook names')
    }
    return { mode: 'none' }
  }

  if (strict && value.length === 0) {
    throw new TypeError('instrumentHooks must be a boolean or an array of hook names')
  }

  const allowlist = new Set()

  for (const hookName of value) {
    if (typeof hookName !== 'string' || !FASTIFY_HOOKS.includes(hookName)) {
      if (strict) {
        throw new TypeError('instrumentHooks must be a boolean or an array of hook names')
      }
      logger?.debug(
        `Ignoring unknown instrumentHooks entry "${hookName}"`
      )
      continue
    }
    allowlist.add(hookName)
  }

  if (allowlist.size === 0) {
    return { mode: 'none' }
  }

  return { mode: 'allowlist', set: allowlist }
}

function getHookPolicy (config, globalPolicy, logger = null) {
  const otel = config?.otel
  if (otel != null && typeof otel === 'object' && otel.instrumentHooks !== undefined) {
    return normalizeInstrumentHooks(otel.instrumentHooks, { strict: false, logger })
  }
  return globalPolicy
}

function shouldInstrumentHandler (config, globalSetting) {
  const otel = config?.otel
  if (otel != null && typeof otel === 'object' && typeof otel.instrumentHandler === 'boolean') {
    return otel.instrumentHandler
  }
  return globalSetting
}

function lifecycleHookBaseName (hookName) {
  if (FASTIFY_HOOKS.includes(hookName)) {
    return hookName
  }
  if (hookName.includes(' - ')) {
    const base = hookName.split(' - ').pop()
    if (FASTIFY_HOOKS.includes(base)) {
      return base
    }
  }
  return null
}

function shouldInstrumentLifecycleHook (hookName, policy) {
  const base = lifecycleHookBaseName(hookName)
  /* c8 ignore start */
  if (base == null) {
    return false
  }
  /* c8 ignore stop */
  if (policy.mode === 'all') {
    return true
  }
  if (policy.mode === 'none') {
    return false
  }
  return policy.set.has(base)
}

// Returns only the path component of a request target. The query string must
// never reach span attributes, as it can carry credentials or personal data.
// The delimiters mirror the ones used by Fastify's router.
function getUrlPath (url, useSemicolonDelimiter) {
  // Absolute-form request targets, e.g. `GET http://host/path HTTP/1.1`
  const path = url.charCodeAt(0) === 47 /* / */
    ? url
    : url.replace(ABSOLUTE_FORM_ORIGIN_REGEXP, '')
  const end = path.search(useSemicolonDelimiter ? /[?#;]/ : /[?#]/)

  return (end === -1 ? path : path.slice(0, end)) || '/'
}

function recordErrorForRequest (request, error) {
  // Tracks the errors already recorded on a child (handler/hook) span so the
  // request span's onError hook does not record the same propagated exception
  // again. Scoped to the request and able to hold primitives (e.g. `throw 'foo'`).
  if (request[kRecordedErrors] == null) {
    request[kRecordedErrors] = new Set()
  }
  request[kRecordedErrors].add(error)
}

class FastifyOtelInstrumentation extends InstrumentationBase {
  logger = null
  _requestHook = null
  _lifecycleHook = null

  constructor (config) {
    super(PACKAGE_NAME, PACKAGE_VERSION, config)
    this.logger = diag.createComponentLogger({ namespace: PACKAGE_NAME })
    this[kIgnorePaths] = null
    this[kRecordExceptions] = true
    this[kInstrumentHooks] = normalizeInstrumentHooks(true)
    this[kInstrumentHandler] = true

    if (config?.recordExceptions != null) {
      if (typeof config.recordExceptions !== 'boolean') {
        throw new TypeError('recordExceptions must be a boolean')
      }

      this[kRecordExceptions] = config.recordExceptions
    }
    if (config?.instrumentHandler != null) {
      if (typeof config.instrumentHandler !== 'boolean') {
        throw new TypeError('instrumentHandler must be a boolean')
      }

      this[kInstrumentHandler] = config.instrumentHandler
    }
    if (typeof config?.requestHook === 'function') {
      this._requestHook = config.requestHook
    }
    if (typeof config?.lifecycleHook === 'function') {
      this._lifecycleHook = config.lifecycleHook
    }

    if (config?.instrumentHooks != null) {
      this[kInstrumentHooks] = normalizeInstrumentHooks(config.instrumentHooks, {
        strict: true,
        logger: this.logger
      })
    }

    if (config?.ignorePaths != null || process.env.OTEL_FASTIFY_IGNORE_PATHS != null) {
      const ignorePaths = config?.ignorePaths ?? process.env.OTEL_FASTIFY_IGNORE_PATHS

      if ((typeof ignorePaths !== 'string' || ignorePaths.length === 0) && typeof ignorePaths !== 'function') {
        throw new TypeError(
          'ignorePaths must be a string or a function'
        )
      }

      let globMatcher = null

      // `path` is only provided for requests. Route patterns are matched as they are,
      // because `?` marks an optional parameter there.
      this[kIgnorePaths] = (routeOptions, path = routeOptions.url) => {
        if (typeof ignorePaths === 'function') {
          return ignorePaths(routeOptions)
        } else {
          // Using minimatch to match the path until path.matchesGlob is out of experimental
          // path.matchesGlob uses minimatch internally
          // Compile the pattern once: it is matched for every route and in every hook of every request
          if (globMatcher == null) {
            const { Minimatch } = require('minimatch')
            globMatcher = new Minimatch(ignorePaths)
          }

          return globMatcher.match(path)
        }
      }
    }
  }

  enable () {
    if (this._handleInitialization === undefined && this.getConfig().registerOnInitialization) {
      this._handleInitialization = (message) => {
        // Cannot use `fastify.register(plugin)` because it is lazily executed and
        // thus requires user code to await fastify instance first.
        this.plugin()(message.fastify, undefined, () => {})

        // Add an empty plugin to keep `app.hasPlugin('@fastify/otel')` invariant
        const emptyPlugin = (_, __, done) => {
          done()
        }
        emptyPlugin[Symbol.for('skip-override')] = true
        emptyPlugin[Symbol.for('fastify.display-name')] = '@fastify/otel'
        message.fastify.register(emptyPlugin)
      }
      dc.subscribe('fastify.initialization', this._handleInitialization)
    }
    return super.enable()
  }

  disable () {
    if (this._handleInitialization) {
      dc.unsubscribe('fastify.initialization', this._handleInitialization)
      this._handleInitialization = undefined
    }
    return super.disable()
  }

  // We do not do patching in this instrumentation
  init () {
    return []
  }

  plugin () {
    const instrumentation = this

    FastifyInstrumentationPlugin[Symbol.for('skip-override')] = true
    FastifyInstrumentationPlugin[Symbol.for('fastify.display-name')] = '@fastify/otel'
    FastifyInstrumentationPlugin[Symbol.for('plugin-meta')] = {
      fastify: SUPPORTED_VERSIONS,
      name: '@fastify/otel',
    }

    return FastifyInstrumentationPlugin

    function FastifyInstrumentationPlugin (instance, opts, done) {
      const { initialConfig } = instance
      // Fastify v5 also accepts router options under `routerOptions`
      const useSemicolonDelimiter = [initialConfig, initialConfig.routerOptions]
        .some(options => options?.useSemicolonDelimiter === true)

      instance.decorate(kInstrumentation, instrumentation)
      // addHook and notfoundHandler are essentially inherited from the prototype
      // what is important is to bound it to the right instance
      instance.decorate(kAddHookOriginal, instance.addHook)
      instance.decorate(kSetNotFoundOriginal, instance.setNotFoundHandler)
      instance.decorateRequest('opentelemetry', function openetelemetry () {
        const ctx = this[kRequestContext]
        const span = this[kRequestSpan]
        const enabled = instrumentation.isEnabled() &&
          !isRouteOtelDisabled(this.routeOptions.config)
        const instrumented = span != null && ctx != null

        return {
          enabled,
          instrumented,
          span,
          tracer: instrumentation.tracer,
          context: ctx,
          inject: (carrier, setter) => {
            return propagation.inject(ctx, carrier, setter)
          },
          extract: (carrier, getter) => {
            return propagation.extract(ctx, carrier, getter)
          }
        }
      })
      instance.decorateRequest(kRequestSpan, null)
      instance.decorateRequest(kRequestContext, null)
      instance.decorateRequest(kErrorStatusSet, false)
      instance.decorateRequest(kRecordedErrors, null)

      instance.addHook('onRoute', function otelWireRoute (routeOptions) {
        if (instrumentation[kIgnorePaths]?.(routeOptions) === true) {
          instrumentation.logger.debug(
            `Ignoring route instrumentation ${routeOptions.method} ${routeOptions.url} because it matches the ignore path`
          )
          return
        }

        if (isRouteOtelDisabled(routeOptions.config)) {
          instrumentation.logger.debug(
            `Ignoring route instrumentation ${routeOptions.method} ${routeOptions.url} because it is disabled`
          )

          return
        }

        const hookPolicy = getHookPolicy(
          routeOptions.config,
          instrumentation[kInstrumentHooks],
          instrumentation.logger
        )

        for (const hook of FASTIFY_HOOKS) {
          if (routeOptions[hook] != null) {
            if (!shouldInstrumentLifecycleHook(hook, hookPolicy)) {
              continue
            }

            const handlerLike = routeOptions[hook]

            if (typeof handlerLike === 'function') {
              routeOptions[hook] = handlerWrapper(handlerLike, hook, {
                [ATTRIBUTE_NAMES.HOOK_NAME]: `${this.pluginName} - route -> ${hook}`,
                [ATTRIBUTE_NAMES.FASTIFY_TYPE]: HOOK_TYPES.ROUTE,
                [ATTR_HTTP_ROUTE]: routeOptions.url,
                [ATTRIBUTE_NAMES.HOOK_CALLBACK_NAME]:
                  handlerLike.name?.length > 0
                    ? handlerLike.name
                    : ANONYMOUS_FUNCTION_NAME /* c8 ignore next */
              })
            } else if (Array.isArray(handlerLike)) {
              const wrappedHandlers = []

              for (const handler of handlerLike) {
                wrappedHandlers.push(
                  handlerWrapper(handler, hook, {
                    [ATTRIBUTE_NAMES.HOOK_NAME]: `${this.pluginName} - route -> ${hook}`,
                    [ATTRIBUTE_NAMES.FASTIFY_TYPE]: HOOK_TYPES.ROUTE,
                    [ATTR_HTTP_ROUTE]: routeOptions.url,
                    [ATTRIBUTE_NAMES.HOOK_CALLBACK_NAME]:
                      handler.name?.length > 0
                        ? handler.name
                        : ANONYMOUS_FUNCTION_NAME
                  })
                )
              }

              routeOptions[hook] = wrappedHandlers
            }
          }
        }

        // We always want to add the onSend hook to the route to be executed last
        if (routeOptions.onSend != null) {
          routeOptions.onSend = Array.isArray(routeOptions.onSend)
            ? [...routeOptions.onSend, finalizeResponseSpanHook]
            : [routeOptions.onSend, finalizeResponseSpanHook]
        } else {
          routeOptions.onSend = finalizeResponseSpanHook
        }

        // We always want to add the onError hook to the route to be executed last
        if (routeOptions.onError != null) {
          routeOptions.onError = Array.isArray(routeOptions.onError)
            ? [...routeOptions.onError, recordErrorInSpanHook]
            : [routeOptions.onError, recordErrorInSpanHook]
        } else {
          routeOptions.onError = recordErrorInSpanHook
        }

        if (shouldInstrumentHandler(routeOptions.config, instrumentation[kInstrumentHandler])) {
          routeOptions.handler = handlerWrapper(routeOptions.handler, 'handler', {
            [ATTRIBUTE_NAMES.HOOK_NAME]: `${this.pluginName} - route-handler`,
            [ATTRIBUTE_NAMES.FASTIFY_TYPE]: HOOK_TYPES.HANDLER,
            [ATTR_HTTP_ROUTE]: routeOptions.url,
            [ATTRIBUTE_NAMES.HOOK_CALLBACK_NAME]:
              routeOptions.handler.name.length > 0
                ? routeOptions.handler.name
                : ANONYMOUS_FUNCTION_NAME
          })
        }
      })

      instance.addHook('onRequest', function startRequestSpanHook (request, _reply, hookDone) {
        if (
          this[kInstrumentation].isEnabled() === false ||
          isRouteOtelDisabled(request.routeOptions.config)
        ) {
          return hookDone()
        }

        const urlPath = getUrlPath(request.url, useSemicolonDelimiter)

        if (this[kInstrumentation][kIgnorePaths]?.({
          url: request.url,
          method: request.method,
        }, urlPath) === true) {
          this[kInstrumentation].logger.debug(
            `Ignoring request ${request.method} ${urlPath} because it matches the ignore path`
          )
          return hookDone()
        }

        let ctx = context.active()

        if (trace.getSpan(ctx) == null) {
          ctx = propagation.extract(ctx, request.headers)
        }

        const rpcMetadata = getRPCMetadata(ctx)

        if (
          request.routeOptions.url != null &&
          rpcMetadata?.type === RPCType.HTTP
        ) {
          rpcMetadata.route = request.routeOptions.url
        }

        const attributes = {
          [ATTRIBUTE_NAMES.ROOT]: '@fastify/otel',
          [ATTR_HTTP_REQUEST_METHOD]: request.method,
          [ATTR_URL_PATH]: urlPath
        }

        if (request.routeOptions.url != null) {
          attributes[ATTR_HTTP_ROUTE] = request.routeOptions.url
        }

        /** @type {import('@opentelemetry/api').Span} */
        // When an upstream HTTP server instrumentation is active (e.g.
        // @opentelemetry/instrumentation-http via auto-instrumentations-node),
        // the incoming request already has a SERVER span and RPC metadata in
        // the active context. Creating a second SERVER span for the same
        // request breaks span-kind semantics and makes backends that map
        // SERVER spans to transactions report the request twice. In that case
        // the request span is INTERNAL; standalone usage keeps SERVER.
        const span = this[kInstrumentation].tracer.startSpan('request', {
          attributes,
          kind: rpcMetadata?.type === RPCType.HTTP ? SpanKind.INTERNAL : SpanKind.SERVER
        }, ctx)

        try {
          this[kInstrumentation]._requestHook?.(span, request)
        } catch (err) {
          this[kInstrumentation].logger.error({ err }, 'requestHook threw')
        }

        request[kRequestContext] = trace.setSpan(ctx, span)
        request[kRequestSpan] = span

        context.with(request[kRequestContext], () => {
          hookDone()
        })
      })

      // onResponse is the last hook to be executed, only added for 404 handlers
      instance.addHook('onResponse', function finalizeNotFoundSpanHook (request, reply, hookDone) {
        const span = request[kRequestSpan]

        if (span != null) {
          applyServerSpanStatus(span, request, reply)
          span.setAttributes({
            [ATTR_HTTP_RESPONSE_STATUS_CODE]: reply.statusCode
          })
          span.end()
        }

        request[kRequestSpan] = null
        request[kErrorStatusSet] = false

        hookDone()
      })

      instance.addHook = addHookPatched
      instance.setNotFoundHandler = setNotFoundHandlerPatched

      done()

      function finalizeResponseSpanHook (request, reply, payload, hookDone) {
        /** @type {import('@opentelemetry/api').Span} */
        const span = request[kRequestSpan]

        if (span != null) {
          // Fastify assigns the final status after onError, so classification
          // waits until the response is finished. A server span stays unset
          // for 4xx, per the OpenTelemetry HTTP semantic conventions.
          applyServerSpanStatus(span, request, reply)

          span.setAttributes({
            [ATTR_HTTP_RESPONSE_STATUS_CODE]: reply.statusCode
          })
          span.end()
        }

        request[kRequestSpan] = null
        request[kErrorStatusSet] = false

        hookDone(null, payload)
      }

      function applyServerSpanStatus (span, request, reply) {
        if (reply.statusCode < 500 || request[kErrorStatusSet] === true) {
          return
        }

        const error = request[kPendingSpanError]
        const status = { code: SpanStatusCode.ERROR }
        if (error?.message != null) {
          status.message = error.message
        }
        span.setStatus(status)
        request[kErrorStatusSet] = true

        // The exception may already have been recorded on the child
        // (handler/hook) span where it was thrown. Recording it again here
        // would make a single thrown error appear as two exception events
        // on the same trace, which backends count as two failures.
        if (
          error != null &&
          instrumentation[kRecordExceptions] !== false &&
          !request[kRecordedErrors]?.has(error)
        ) {
          span.recordException(error)
        }
      }

      function recordErrorInSpanHook (request, reply, error, hookDone) {
        if (request[kRequestSpan] != null) {
          request[kPendingSpanError] = error
        }

        hookDone()
      }

      function addHookPatched (name, hook) {
        const addHookOriginal = this[kAddHookOriginal]

        if (
          FASTIFY_HOOKS.includes(name) &&
          instrumentation[kInstrumentHooks].mode !== 'none'
        ) {
          return addHookOriginal.call(
            this,
            name,
            handlerWrapper(hook, name, {
              [ATTRIBUTE_NAMES.HOOK_NAME]: `${this.pluginName} - ${name}`,
              [ATTRIBUTE_NAMES.FASTIFY_TYPE]: HOOK_TYPES.INSTANCE,
              [ATTRIBUTE_NAMES.HOOK_CALLBACK_NAME]:
                hook.name?.length > 0
                  ? hook.name
                  : ANONYMOUS_FUNCTION_NAME /* c8 ignore next */
            })
          )
        } else {
          return addHookOriginal.call(this, name, hook)
        }
      }

      function wrapNotFoundHookHandler (handlerLike, hookName, getSpanAttributes) {
        if (Array.isArray(handlerLike)) {
          return handlerLike.map(handler => handlerWrapper(handler, hookName, getSpanAttributes(handler)))
        }

        return handlerWrapper(handlerLike, hookName, getSpanAttributes(handlerLike))
      }

      function setNotFoundHandlerPatched (hooks, handler) {
        const setNotFoundHandlerOriginal = this[kSetNotFoundOriginal]
        if (typeof hooks === 'function') {
          handler = handlerWrapper(hooks, 'notFoundHandler', {
            [ATTRIBUTE_NAMES.HOOK_NAME]: `${this.pluginName} - not-found-handler`,
            [ATTRIBUTE_NAMES.FASTIFY_TYPE]: HOOK_TYPES.INSTANCE,
            [ATTRIBUTE_NAMES.HOOK_CALLBACK_NAME]:
              hooks.name?.length > 0
                ? hooks.name
                : ANONYMOUS_FUNCTION_NAME /* c8 ignore next */
          })
          setNotFoundHandlerOriginal.call(this, handler)
        } else {
          const globalHookPolicy = instrumentation[kInstrumentHooks]

          if (
            hooks.preValidation != null &&
            shouldInstrumentLifecycleHook('preValidation', globalHookPolicy)
          ) {
            hooks.preValidation = wrapNotFoundHookHandler(hooks.preValidation, 'notFoundHandler - preValidation', handler => ({
              [ATTRIBUTE_NAMES.HOOK_NAME]: `${this.pluginName} - not-found-handler - preValidation`,
              [ATTRIBUTE_NAMES.FASTIFY_TYPE]: HOOK_TYPES.INSTANCE,
              [ATTRIBUTE_NAMES.HOOK_CALLBACK_NAME]:
                handler.name?.length > 0
                  ? handler.name
                  : ANONYMOUS_FUNCTION_NAME /* c8 ignore next */
            }))
          }

          if (
            hooks.preHandler != null &&
            shouldInstrumentLifecycleHook('preHandler', globalHookPolicy)
          ) {
            hooks.preHandler = wrapNotFoundHookHandler(hooks.preHandler, 'notFoundHandler - preHandler', handler => ({
              [ATTRIBUTE_NAMES.HOOK_NAME]: `${this.pluginName} - not-found-handler - preHandler`,
              [ATTRIBUTE_NAMES.FASTIFY_TYPE]: HOOK_TYPES.INSTANCE,
              [ATTRIBUTE_NAMES.HOOK_CALLBACK_NAME]:
                handler.name?.length > 0
                  ? handler.name
                  : ANONYMOUS_FUNCTION_NAME /* c8 ignore next */
            }))
          }

          handler = handlerWrapper(handler, 'notFoundHandler', {
            [ATTRIBUTE_NAMES.HOOK_NAME]: `${this.pluginName} - not-found-handler`,
            [ATTRIBUTE_NAMES.FASTIFY_TYPE]: HOOK_TYPES.INSTANCE,
            [ATTRIBUTE_NAMES.HOOK_CALLBACK_NAME]:
              handler.name?.length > 0
                ? handler.name
                : ANONYMOUS_FUNCTION_NAME /* c8 ignore next */
          })
          setNotFoundHandlerOriginal.call(this, hooks, handler)
        }
      }

      // regular handlers are (request, reply), @fastify/websocket handlers are (socket, request)
      function getRequestFromArgs (args) {
        for (const arg of args) {
          if (arg?.routeOptions && arg.url && arg.method) {
            return arg
          }
        }
        return null
      }

      function handlerWrapper (handler, hookName, spanAttributes = {}) {
        return function handlerWrapped (...args) {
          /** @type {FastifyOtelInstrumentation} */
          const instrumentation = this[kInstrumentation]

          const request = getRequestFromArgs(args)
          if (request === null) {
            instrumentation.logger.debug(
              `Ignoring route instrumentation because ${hookName} was called without a Fastify request argument`
            )
            return handler.call(this, ...args)
          }

          if (instrumentation.isEnabled() === false || isRouteOtelDisabled(request.routeOptions.config)) {
            instrumentation.logger.debug(
              `Ignoring route instrumentation ${request.routeOptions.method} ${request.routeOptions.url} because it is disabled`
            )
            return handler.call(this, ...args)
          }

          if (instrumentation[kIgnorePaths]?.({
            url: request.url,
            method: request.method,
          }, getUrlPath(request.url, useSemicolonDelimiter)) === true) {
            instrumentation.logger.debug(
              `Ignoring route instrumentation ${request.routeOptions.method} ${request.routeOptions.url} because it matches the ignore path`
            )
            return handler.call(this, ...args)
          }

          if (lifecycleHookBaseName(hookName) != null) {
            const hookPolicy = getHookPolicy(
              request.routeOptions.config,
              instrumentation[kInstrumentHooks],
              instrumentation.logger
            )
            if (!shouldInstrumentLifecycleHook(hookName, hookPolicy)) {
              instrumentation.logger.debug(
                `Ignoring hook instrumentation for ${hookName} because instrumentHooks excludes it`
              )
              return handler.call(this, ...args)
            }
          }

          /* c8 ignore next */
          const ctx = request[kRequestContext] ?? context.active()
          const handlerName = handler.name?.length > 0
            ? handler.name
            : this.pluginName /* c8 ignore next */ ?? ANONYMOUS_FUNCTION_NAME /* c8 ignore next */

          const span = instrumentation.tracer.startSpan(
            `${hookName} - ${handlerName}`,
            {
              attributes: spanAttributes
            },
            ctx
          )

          if (instrumentation._lifecycleHook != null) {
            try {
              instrumentation._lifecycleHook(span, {
                hookName,
                request,
                handler: handlerName
              })
            } catch (err) {
              instrumentation.logger.error({ err }, 'Execution of lifecycleHook failed')
            }
          }

          return context.with(
            trace.setSpan(ctx, span),
            function () {
              try {
                const res = handler.call(this, ...args)

                if (typeof res?.then === 'function') {
                  return res.then(
                    result => {
                      span.end()
                      return result
                    },
                    error => {
                      span.setStatus({
                        code: SpanStatusCode.ERROR,
                        message: error.message
                      })
                      if (instrumentation[kRecordExceptions] !== false) {
                        span.recordException(error)
                        recordErrorForRequest(request, error)
                      }
                      span.end()
                      return Promise.reject(error)
                    }
                  )
                }

                span.end()
                return res
              } catch (error) {
                span.setStatus({
                  code: SpanStatusCode.ERROR,
                  message: error.message
                })
                if (instrumentation[kRecordExceptions] !== false) {
                  span.recordException(error)
                  recordErrorForRequest(request, error)
                }
                span.end()
                throw error
              }
            },
            this
          )
        }
      }
    }
  }
}

module.exports = FastifyOtelInstrumentation
module.exports.FastifyOtelInstrumentation = FastifyOtelInstrumentation
