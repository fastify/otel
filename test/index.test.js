'use strict'

const {
  test,
  describe,
  before,
  after,
  afterEach,
  beforeEach
} = require('node:test')
const assert = require('node:assert')
const http = require('node:http')
const Fastify = require(process.env.FASTIFY_VERSION || 'fastify')

const {
  AsyncLocalStorageContextManager
} = require('@opentelemetry/context-async-hooks')
const { W3CTraceContextPropagator } = require('@opentelemetry/core')
const {
  TracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
  AlwaysOnSampler
} = require('@opentelemetry/sdk-trace')
const {
  context,
  SpanKind,
  SpanStatusCode,
  trace,
  propagation
} = require('@opentelemetry/api')

const { HttpInstrumentation } = require('@opentelemetry/instrumentation-http')

const fp = require('fastify-plugin')

const FastifyInstrumentation = require('..')

describe('FastifyInstrumentation', () => {
  const httpInstrumentation = new HttpInstrumentation()
  const instrumentation = new FastifyInstrumentation()
  const contextManager = new AsyncLocalStorageContextManager()
  const memoryExporter = new InMemorySpanExporter()
  const spanProcessor = new SimpleSpanProcessor({ exporter: memoryExporter })
  const provider = new TracerProvider({
    sampler: new AlwaysOnSampler(),
    spanProcessors: [spanProcessor]
  })

  trace.setGlobalTracerProvider(provider)
  propagation.setGlobalPropagator(new W3CTraceContextPropagator())
  context.setGlobalContextManager(contextManager)
  httpInstrumentation.setTracerProvider(provider)
  instrumentation.setTracerProvider(provider)

  describe('Instrumentation#disabled', () => {
    test('should not create spans if disabled', async t => {
      before(() => {
        contextManager.enable()
      })

      after(() => {
        contextManager.disable()
        spanProcessor.forceFlush()
        memoryExporter.reset()
        instrumentation.disable()
        httpInstrumentation.disable()
      })

      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)
      app.register(fp(async function (fastify) {
        fastify.addHook('onRequest', (_request, _reply, done) => done())
      }))

      app.get('/', async (request, reply) => 'hello world')

      instrumentation.disable()

      const response = await app.inject({
        method: 'GET',
        url: '/'
      })

      const spans = memoryExporter
        .getFinishedSpans()
        .find(span => span.instrumentationScope.name === '@fastify/otel')

      assert.ok(spans == null)
      assert.equal(response.statusCode, 200)
      assert.equal(response.body, 'hello world')
    })

    test('should not create spans if disabled (route config)', async t => {
      before(() => {
        contextManager.enable()
      })

      after(() => {
        contextManager.disable()
        spanProcessor.forceFlush()
        memoryExporter.reset()
        instrumentation.disable()
        httpInstrumentation.disable()
      })

      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)
      app.register(fp(async function (fastify) {
        fastify.addHook('onRequest', (_request, _reply, done) => done())
      }))

      app.get('/', { config: { otel: false } }, async (request, reply) => 'hello world')

      instrumentation.disable()

      const response = await app.inject({
        method: 'GET',
        url: '/'
      })
      const spans = memoryExporter
        .getFinishedSpans()
        .find(span => span.instrumentationScope.name === '@fastify/otel')

      assert.ok(spans == null)
      assert.equal(response.statusCode, 200)
      assert.equal(response.body, 'hello world')
    })

    test('should not create spans for hooks if disabled', async t => {
      before(() => {
        contextManager.enable()
      })

      after(() => {
        contextManager.disable()
        spanProcessor.forceFlush()
        memoryExporter.reset()
        instrumentation.disable()
        httpInstrumentation.disable()
      })

      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)
      app.register(fp(async function (fastify) {
        fastify.addHook('onRequest', (_request, _reply, done) => done())
      }))
      instrumentation.disable()

      app.get('/', { preHandler: (request, reply, done) => { done() } }, async (request, reply) => 'hello world')

      const response = await app.inject({
        method: 'GET',
        url: '/'
      })

      const spans = memoryExporter
        .getFinishedSpans()
        .find(span => span.instrumentationScope.name === '@fastify/otel')

      assert.ok(spans == null)
      assert.equal(response.statusCode, 200)
      assert.equal(response.body, 'hello world')
    })

    test('should not create spans for hooks if disabled (route config)', async t => {
      before(() => {
        contextManager.enable()
      })

      after(() => {
        contextManager.disable()
        spanProcessor.forceFlush()
        memoryExporter.reset()
        instrumentation.disable()
        httpInstrumentation.disable()
      })

      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      app.get('/', { config: { otel: false }, preHandler: (request, reply, done) => { done() } }, async (request, reply) => 'hello world')

      const response = await app.inject({
        method: 'GET',
        url: '/'
      })

      const spans = memoryExporter
        .getFinishedSpans()
        .find(span => span.instrumentationScope.name === '@fastify/otel')

      assert.ok(spans == null)
      assert.equal(response.statusCode, 200)
      assert.equal(response.body, 'hello world')
    })
  })

  describe('Instrumentation#enabled', () => {
    beforeEach(() => {
      instrumentation.enable()
      httpInstrumentation.enable()
      contextManager.enable()
    })

    afterEach(() => {
      contextManager.disable()
      instrumentation.disable()
      httpInstrumentation.disable()
      spanProcessor.forceFlush()
      memoryExporter.reset()
    })

    test('should attach plugin if registerOnInitialization is true', async () => {
      const instrumentation = new FastifyInstrumentation({
        registerOnInitialization: true
      })
      assert.notEqual(instrumentation._handleInitialization, undefined)

      const app = await Fastify()
      assert.ok(app.hasPlugin('@fastify/otel'))
      app.close()

      instrumentation.disable()
      assert.equal(instrumentation._handleInitialization, undefined)
    })

    test('shouldn\'t attach plugin if registerOnInitialization isn\'t set', async () => {
      const instrumentation = new FastifyInstrumentation()
      assert.equal(instrumentation._handleInitialization, undefined)

      const app = await Fastify()
      assert.equal(app.hasPlugin('@fastify/otel'), false)
      app.close()
    })

    test('should ignore route path instrumentation if FastifyOptions#ignorePaths is set (string|glob)', async () => {
      const instrumentation = new FastifyInstrumentation({
        ignorePaths: '/health/*'
      })

      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)
      app.register(fp(async function (fastify) {
        fastify.addHook('onRequest', (_request, _reply, done) => done())
      }))

      app.get('/health/up', { preHandler: (request, reply, done) => { done() } }, async (request, reply) => 'hello world')

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/health/up`
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      assert.equal(spans.length, 0)
      assert.equal(await response.text(), 'hello world')
      assert.equal(response.status, 200)
    })

    test('should compile a string FastifyOptions#ignorePaths glob only once', async t => {
      const minimatch = t.mock.method(require('minimatch'), 'Minimatch')
      const instrumentation = new FastifyInstrumentation({
        ignorePaths: '/health/*'
      })

      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)
      app.register(fp(async function (fastify) {
        fastify.addHook('onRequest', (_request, _reply, done) => done())
      }))

      app.get('/health/up', { preHandler: (request, reply, done) => { done() } }, async (request, reply) => 'hello world')
      app.get('/hello', { preHandler: (request, reply, done) => { done() } }, async (request, reply) => 'hello world')

      t.after(() => app.close())
      memoryExporter.reset()

      for (const url of ['/health/up', '/hello', '/health/up', '/hello']) {
        const response = await app.inject({ method: 'GET', url })
        assert.equal(response.statusCode, 200)
      }

      const routes = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')
        .map(span => span.attributes['http.route'])

      // The glob is still applied: only the route outside it is traced
      assert.ok(routes.includes('/hello'))
      assert.ok(!routes.includes('/health/up'))
      // Matched for each route and in every hook and handler of each request, but compiled once
      assert.equal(minimatch.mock.callCount(), 1)
    })

    describe('request targets with a query string', () => {
      async function getUrlPaths (t, { targets, fastifyOptions, ignorePaths, path = '/lookup' }) {
        const instrumentation = new FastifyInstrumentation({ ignorePaths })
        const app = Fastify(fastifyOptions)

        await app.register(instrumentation.plugin())
        app.get(path, { preHandler: (_request, _reply, done) => { done() } }, async () => 'hello world')
        await app.listen({ port: 0, host: '127.0.0.1' })
        t.after(() => app.close())
        memoryExporter.reset()

        for (const target of targets) {
          // fetch() normalizes the URL, http.request() sends the target verbatim
          await new Promise((resolve, reject) => {
            http.get({ host: '127.0.0.1', port: app.server.address().port, path: target, agent: false }, res => {
              res.resume()
              res.on('end', resolve)
            }).on('error', reject)
          })
        }

        const spans = memoryExporter
          .getFinishedSpans()
          .filter(span => span.instrumentationScope.name === '@fastify/otel')

        assert.ok(!JSON.stringify(spans.map(span => [span.name, span.attributes, span.events])).includes('secret'))

        return {
          spans,
          paths: spans.filter(span => span.name === 'request').map(span => span.attributes['url.path'])
        }
      }

      test('should only export the path in url.path', async t => {
        const { paths } = await getUrlPaths(t, {
          targets: [
            '/lookup',
            '/lookup?token=secret',
            '/lookup?next=/a/b?token=secret',
            '/lookup#secret',
            '/missing?token=secret',
            'http://user:secret@example.com/lookup?token=secret',
            'http://example.com?token=secret'
          ]
        })

        assert.deepStrictEqual(paths, [
          '/lookup', '/lookup', '/lookup', '/lookup', '/missing', '/lookup', '/'
        ])
      })

      test('should honor useSemicolonDelimiter', async t => {
        const { paths } = await getUrlPaths(t, {
          targets: ['/lookup;token=secret'],
          fastifyOptions: { useSemicolonDelimiter: true }
        })

        assert.deepStrictEqual(paths, ['/lookup'])
      })

      test('should honor routerOptions.useSemicolonDelimiter', async t => {
        const { paths } = await getUrlPaths(t, {
          targets: ['/lookup;token=secret'],
          fastifyOptions: { routerOptions: { useSemicolonDelimiter: true } }
        })

        assert.deepStrictEqual(paths, ['/lookup'])
      })

      test('should keep semicolons when they are not a delimiter', async t => {
        const { paths } = await getUrlPaths(t, {
          targets: ['/lookup;v=1?token=secret'],
          fastifyOptions: { useSemicolonDelimiter: false }
        })

        assert.deepStrictEqual(paths, ['/lookup;v=1'])
      })

      test('should match a string ignorePaths against the path only', async t => {
        const targets = ['/health/up', '/health/up?token=secret', '/health/up?next=/a/b']

        for (const ignorePaths of ['/health/up', '/health/*']) {
          const { spans } = await getUrlPaths(t, { targets, ignorePaths, path: '/health/up' })
          assert.equal(spans.length, 0)
        }
      })

      test('should pass the raw url to an ignorePaths function', async t => {
        const urls = new Set()
        await getUrlPaths(t, {
          targets: ['/lookup?token=secret'],
          ignorePaths: ({ url }) => { urls.add(url); return false }
        })

        assert.deepStrictEqual([...urls], ['/lookup', '/lookup?token=secret'])
      })
    })

    test('should ignore route path instrumentation if FastifyOptions#ignorePaths is set (function)', async () => {
      const instrumentation = new FastifyInstrumentation({
        ignorePaths: (opts) => opts.url.includes('/health')
      })

      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)
      app.register(fp(async function (fastify) {
        fastify.addHook('onRequest', (_request, _reply, done) => done())
      }))

      app.get('/health', { onRequest: (request, reply, done) => { done() } }, async (request, reply) => 'hello world')

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/health`
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      assert.equal(spans.length, 0)
      assert.equal(await response.text(), 'hello world')
      assert.equal(response.status, 200)
    })

    test('should create anonymous span (simple case)', async t => {
      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      app.get('/', async (request, reply) => 'hello world')

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/`
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      const [end, start] = spans

      assert.equal(spans.length, 2)
      assert.equal(start.name, 'request')
      assert.deepStrictEqual(start.attributes, {
        'fastify.root': '@fastify/otel',
        'http.route': '/',
        'url.path': '/',
        'http.request.method': 'GET',
        'http.response.status_code': 200
      })

      assert.equal(start.status.code, SpanStatusCode.UNSET)
      // http instrumentation is enabled in this suite, so the request span is
      // demoted to INTERNAL (the SERVER span belongs to instrumentation-http)
      assert.equal(start.kind, SpanKind.INTERNAL)

      assert.equal(end.name, 'handler - fastify -> @fastify/otel')
      assert.deepStrictEqual(end.attributes, {
        'hook.name': 'fastify -> @fastify/otel - route-handler',
        'fastify.type': 'request-handler',
        'http.route': '/',
        'hook.callback.name': 'anonymous'
      })
      assert.equal(response.status, 200)
      assert.equal(await response.text(), 'hello world')
    })

    test('should keep SERVER kind when no upstream http instrumentation is active', async t => {
      // Without @opentelemetry/instrumentation-http there is no RPC metadata
      // in the active context, so the request span is the root server span.
      httpInstrumentation.disable()

      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      app.get('/', async (request, reply) => 'hello world')

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/`
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      const [, start] = spans

      assert.equal(spans.length, 2)
      assert.equal(start.name, 'request')
      assert.equal(start.kind, SpanKind.SERVER)
      assert.equal(response.status, 200)
      assert.equal(await response.text(), 'hello world')
    })

    test('should infer propagated span', async t => {
      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      app.get('/', async function helloworld () {
        return 'hello world'
      })

      await app.listen()

      after(() => app.close())

      let ctx = context.active()
      const span = trace.getTracer().startSpan('test-fetch', {}, ctx)

      ctx = trace.setSpan(ctx, span)

      const headers = {}

      propagation.inject(ctx, headers)

      const response = await fetch(
        `http://localhost:${app.server.address().port}/`,
        {
          headers
        }
      )

      span.end()

      const fastifySpans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')
      const [httpSpan] = memoryExporter
        .getFinishedSpans()
        .filter(
          span =>
            span.instrumentationScope.name ===
            '@opentelemetry/instrumentation-http'
        )

      const [end, start] = fastifySpans

      assert.equal(fastifySpans.length, 2)
      assert.equal(start.name, 'request')
      assert.deepStrictEqual(start.attributes, {
        'fastify.root': '@fastify/otel',
        'http.route': '/',
        'url.path': '/',
        'http.request.method': 'GET',
        'http.response.status_code': 200
      })
      assert.equal(end.name, 'handler - helloworld')
      assert.deepStrictEqual(end.attributes, {
        'hook.name': 'fastify -> @fastify/otel - route-handler',
        'fastify.type': 'request-handler',
        'http.route': '/',
        'hook.callback.name': 'helloworld'
      })
      assert.equal(start.kind, SpanKind.INTERNAL)
      assert.equal(httpSpan.kind, SpanKind.SERVER)
      assert.equal(end.parentSpanContext.spanId, start.spanContext().spanId)
      assert.equal(start.parentSpanContext.spanId, httpSpan.spanContext().spanId)
      assert.equal(httpSpan.parentSpanContext.spanId, span.spanContext().spanId)
      assert.equal(start.spanContext().traceId, span.spanContext().traceId)
      assert.equal(response.status, 200)
      assert.equal(await response.text(), 'hello world')
    })

    test('should create named span (simple case)', async t => {
      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      app.get('/', async function helloworld () {
        return 'hello world'
      })

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/`
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      const [end, start] = spans

      assert.equal(spans.length, 2)
      assert.deepStrictEqual(start.attributes, {
        'fastify.root': '@fastify/otel',
        'http.route': '/',
        'url.path': '/',
        'http.request.method': 'GET',
        'http.response.status_code': 200
      })

      assert.equal(end.name, 'handler - helloworld')
      assert.deepStrictEqual(end.attributes, {
        'hook.name': 'fastify -> @fastify/otel - route-handler',
        'fastify.type': 'request-handler',
        'http.route': '/',
        'hook.callback.name': 'helloworld'
      })
      assert.equal(end.parentSpanContext.spanId, start.spanContext().spanId)
      assert.equal(response.status, 200)
      assert.equal(await response.text(), 'hello world')
    })

    test('should set http.route to route pattern for parameterized routes', async t => {
      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      app.get('/users/:userId', async function getUser (request, reply) {
        return { userId: request.params.userId }
      })

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/users/123`
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      const [end, start] = spans

      assert.equal(spans.length, 2)
      assert.equal(start.name, 'request')
      assert.deepStrictEqual(start.attributes, {
        'fastify.root': '@fastify/otel',
        'http.route': '/users/:userId',
        'url.path': '/users/123',
        'http.request.method': 'GET',
        'http.response.status_code': 200
      })

      assert.equal(end.name, 'handler - getUser')
      assert.deepStrictEqual(end.attributes, {
        'hook.name': 'fastify -> @fastify/otel - route-handler',
        'fastify.type': 'request-handler',
        'http.route': '/users/:userId',
        'hook.callback.name': 'getUser'
      })
      assert.equal(end.parentSpanContext.spanId, start.spanContext().spanId)
      assert.equal(response.status, 200)
      assert.deepStrictEqual(await response.json(), { userId: '123' })
    })

    test('should handle route parameters in prefixed plugins', async t => {
      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      await app.register(
        async function plugin (app, opts) {
          app.get('/foo/:id', async function hello (request, reply) {
            return 'hello world'
          })
        },
        { prefix: '/test' }
      )

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/test/foo/123`
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      const [end, start] = spans

      assert.equal(spans.length, 2)
      assert.equal(start.name, 'request')
      assert.deepStrictEqual(start.attributes, {
        'fastify.root': '@fastify/otel',
        'http.route': '/test/foo/:id',
        'url.path': '/test/foo/123',
        'http.request.method': 'GET',
        'http.response.status_code': 200
      })

      assert.equal(end.name, 'handler - hello')
      assert.deepStrictEqual(end.attributes, {
        'hook.name': 'plugin - route-handler',
        'fastify.type': 'request-handler',
        'http.route': '/test/foo/:id',
        'hook.callback.name': 'hello'
      })
      assert.equal(end.parentSpanContext.spanId, start.spanContext().spanId)
      assert.equal(response.status, 200)
      assert.equal(await response.text(), 'hello world')
    })

    test('should create span for different hooks', async t => {
      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      app.get(
        '/',
        {
          preHandler: function somePreHandler (request, reply, done) {
            done()
          },
          onRequest: [
            function onRequest1 (request, reply, done) {
              done()
            },
            function (request, reply, done) {
              done()
            }
          ]
        },
        async function helloworld () {
          return 'hello world'
        }
      )

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/`
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      const [preHandler, onReq2, onReq1, end, start] = spans

      assert.equal(spans.length, 5)
      assert.deepStrictEqual(start.attributes, {
        'fastify.root': '@fastify/otel',
        'http.route': '/',
        'url.path': '/',
        'http.request.method': 'GET',
        'http.response.status_code': 200
      })

      assert.equal(onReq1.name, 'onRequest - onRequest1')
      assert.deepStrictEqual(onReq1.attributes, {
        'fastify.type': 'route-hook',
        'hook.callback.name': 'onRequest1',
        'hook.name': 'fastify -> @fastify/otel - route -> onRequest',
        'http.route': '/',
      })
      assert.equal(onReq2.name, 'onRequest - fastify -> @fastify/otel')
      assert.deepStrictEqual(onReq2.attributes, {
        'fastify.type': 'route-hook',
        'hook.callback.name': 'anonymous',
        'hook.name': 'fastify -> @fastify/otel - route -> onRequest',
        'http.route': '/',
      })
      assert.equal(preHandler.name, 'preHandler - somePreHandler')
      assert.deepStrictEqual(preHandler.attributes, {
        'fastify.type': 'route-hook',
        'hook.callback.name': 'somePreHandler',
        'hook.name': 'fastify -> @fastify/otel - route -> preHandler',
        'http.route': '/',
      })
      assert.equal(end.name, 'handler - helloworld')
      assert.deepStrictEqual(end.attributes, {
        'hook.name': 'fastify -> @fastify/otel - route-handler',
        'fastify.type': 'request-handler',
        'http.route': '/',
        'hook.callback.name': 'helloworld',
      })
      assert.equal(end.parentSpanContext.spanId, start.spanContext().spanId)
      assert.equal(response.status, 200)
      assert.equal(await response.text(), 'hello world')
    })

    test('should not create lifecycle hook spans when instrumentHooks is false globally', async t => {
      const localInstrumentation = new FastifyInstrumentation({ instrumentHooks: false })
      localInstrumentation.setTracerProvider(provider)
      const app = Fastify()
      const plugin = localInstrumentation.plugin()

      await app.register(plugin)

      app.get(
        '/',
        {
          onRequest: (request, reply, done) => { done() },
          preHandler: (request, reply, done) => { done() }
        },
        async function helloworld () {
          return 'hello world'
        }
      )

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/`
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      assert.equal(spans.length, 2)
      assert.equal(spans.find(s => s.name === 'request') != null, true)
      assert.equal(spans.find(s => s.name === 'handler - helloworld') != null, true)
      assert.equal(spans.find(s => s.name.startsWith('onRequest -')), undefined)
      assert.equal(spans.find(s => s.name.startsWith('preHandler -')), undefined)
      assert.equal(response.status, 200)
    })

    test('should not create lifecycle hook spans when route config disables instrumentHooks', async t => {
      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      app.get(
        '/',
        {
          config: { otel: { instrumentHooks: false } },
          onRequest: (request, reply, done) => { done() },
          preHandler: (request, reply, done) => { done() }
        },
        async function helloworld () {
          return 'hello world'
        }
      )

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/`
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      assert.equal(spans.length, 2)
      assert.equal(spans.find(s => s.name.startsWith('onRequest -')), undefined)
      assert.equal(spans.find(s => s.name.startsWith('preHandler -')), undefined)
      assert.equal(response.status, 200)
    })

    test('should not create handler spans when instrumentHandler is false globally', async t => {
      const localInstrumentation = new FastifyInstrumentation({ instrumentHandler: false })
      localInstrumentation.setTracerProvider(provider)
      const app = Fastify()
      const plugin = localInstrumentation.plugin()

      await app.register(plugin)

      app.get('/', async function helloworld () {
        return 'hello world'
      })

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/`
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      assert.equal(spans.length, 1)
      assert.equal(spans[0].name, 'request')
      assert.equal(response.status, 200)
      assert.equal(await response.text(), 'hello world')
    })

    test('should not create handler spans when route config disables instrumentHandler', async t => {
      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      app.get(
        '/',
        { config: { otel: { instrumentHandler: false } } },
        async function helloworld () {
          return 'hello world'
        }
      )

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/`
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      assert.equal(spans.length, 1)
      assert.equal(spans[0].name, 'request')
      assert.equal(response.status, 200)
      assert.equal(await response.text(), 'hello world')
    })

    test('should override global instrumentHandler false per route', async t => {
      const localInstrumentation = new FastifyInstrumentation({ instrumentHandler: false })
      localInstrumentation.setTracerProvider(provider)
      const app = Fastify()
      const plugin = localInstrumentation.plugin()

      await app.register(plugin)

      app.get(
        '/',
        { config: { otel: { instrumentHandler: true } } },
        async function helloworld () {
          return 'hello world'
        }
      )

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/`
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      assert.equal(spans.length, 2)
      assert.equal(spans.find(s => s.name === 'request') != null, true)
      assert.equal(spans.find(s => s.name === 'handler - helloworld') != null, true)
      assert.equal(response.status, 200)
      assert.equal(await response.text(), 'hello world')
    })

    test('should create only allowlisted lifecycle hook spans when instrumentHooks is an array', async t => {
      const localInstrumentation = new FastifyInstrumentation({
        instrumentHooks: ['preHandler']
      })
      localInstrumentation.setTracerProvider(provider)
      const app = Fastify()
      const plugin = localInstrumentation.plugin()

      await app.register(plugin)

      app.get(
        '/',
        {
          onRequest: (request, reply, done) => { done() },
          preHandler: function somePreHandler (request, reply, done) { done() }
        },
        async function helloworld () {
          return 'hello world'
        }
      )

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/`
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      assert.equal(spans.length, 3)
      assert.equal(spans.find(s => s.name === 'preHandler - somePreHandler') != null, true)
      assert.equal(spans.find(s => s.name.startsWith('onRequest -')), undefined)
      assert.equal(response.status, 200)
    })

    test('should treat invalid per-route instrumentHooks value as none', async t => {
      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      app.get(
        '/',
        {
          config: { otel: { instrumentHooks: null } },
          onRequest: (request, reply, done) => { done() }
        },
        async function helloworld () {
          return 'hello world'
        }
      )

      await app.listen()

      after(() => app.close())

      await fetch(`http://localhost:${app.server.address().port}/`)

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      assert.equal(spans.length, 2)
    })

    test('should ignore invalid per-route instrumentHooks allowlist entries', async t => {
      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      app.get(
        '/',
        {
          config: { otel: { instrumentHooks: ['notAHook'] } },
          onRequest: (request, reply, done) => { done() }
        },
        async function helloworld () {
          return 'hello world'
        }
      )

      await app.listen()

      after(() => app.close())

      await fetch(`http://localhost:${app.server.address().port}/`)

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      assert.equal(spans.length, 2)
      assert.equal(spans.find(s => s.name.startsWith('onRequest -')), undefined)
    })

    test('should skip instance lifecycle hooks excluded by global instrumentHooks allowlist', async t => {
      const localInstrumentation = new FastifyInstrumentation({
        instrumentHooks: ['preHandler']
      })
      localInstrumentation.setTracerProvider(provider)
      const app = Fastify()
      const plugin = localInstrumentation.plugin()

      await app.register(plugin)
      app.addHook('onRequest', function instanceOnRequest (request, reply, done) {
        done()
      })

      app.get(
        '/',
        {
          preHandler: function routePreHandler (request, reply, done) { done() }
        },
        async function helloworld () {
          return 'hello world'
        }
      )

      await app.listen()

      after(() => app.close())

      await fetch(`http://localhost:${app.server.address().port}/`)

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      assert.equal(spans.length, 3)
      assert.equal(spans.find(s => s.name.startsWith('onRequest -')), undefined)
      assert.equal(spans.find(s => s.name === 'preHandler - routePreHandler') != null, true)
    })

    test('should override global instrumentHooks false with per-route allowlist', async t => {
      const localInstrumentation = new FastifyInstrumentation({ instrumentHooks: false })
      localInstrumentation.setTracerProvider(provider)
      const app = Fastify()
      const plugin = localInstrumentation.plugin()

      await app.register(plugin)

      app.get(
        '/',
        {
          config: { otel: { instrumentHooks: ['onRequest'] } },
          onRequest: function routeOnRequest (request, reply, done) { done() },
          preHandler: (request, reply, done) => { done() }
        },
        async function helloworld () {
          return 'hello world'
        }
      )

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/`
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      assert.equal(spans.length, 3)
      assert.equal(spans.find(s => s.name === 'onRequest - routeOnRequest') != null, true)
      assert.equal(spans.find(s => s.name.startsWith('preHandler -')), undefined)
      assert.equal(response.status, 200)
    })

    test('should create span for different hooks (patched)', async t => {
      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      app.get(
        '/',
        {
          onSend: function onSend (request, reply, payload, done) {
            done(null, payload)
          }
        },
        async function helloworld () {
          return 'hello world'
        }
      )

      app.addHook('preValidation', function preValidation (request, reply, done) {
        done()
      })

      // Should not be patched
      app.addHook('onReady', function (done) {
        done()
      })

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/`
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      const [preValidation, end, start, onReq1] = spans

      assert.equal(spans.length, 4)
      assert.deepStrictEqual(start.attributes, {
        'fastify.root': '@fastify/otel',
        'http.route': '/',
        'url.path': '/',
        'http.request.method': 'GET',
        'http.response.status_code': 200
      })
      assert.equal(onReq1.name, 'onSend - onSend')
      assert.deepStrictEqual(onReq1.attributes, {
        'fastify.type': 'route-hook',
        'hook.callback.name': 'onSend',
        'hook.name': 'fastify -> @fastify/otel - route -> onSend',
        'http.route': '/'
      })
      assert.equal(preValidation.name, 'preValidation - preValidation')
      assert.deepStrictEqual(preValidation.attributes, {
        'fastify.type': 'hook',
        'hook.callback.name': 'preValidation',
        'hook.name': 'fastify -> @fastify/otel - preValidation'
      })
      assert.equal(end.name, 'handler - helloworld')
      assert.deepStrictEqual(end.attributes, {
        'hook.name': 'fastify -> @fastify/otel - route-handler',
        'fastify.type': 'request-handler',
        'http.route': '/',
        'hook.callback.name': 'helloworld'
      })
      assert.equal(end.parentSpanContext.spanId, start.spanContext().spanId)
      assert.equal(response.status, 200)
      assert.equal(await response.text(), 'hello world')
    })

    test('should create span for different hooks (error scenario)', async t => {
      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      app.get('/', async function helloworld () {
        return 'hello world'
      })

      app.addHook('preHandler', function (request, reply, done) {
        throw new Error('error')
      })

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/`
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      const [preHandler, start] = spans

      assert.equal(spans.length, 2)
      assert.deepStrictEqual(start.attributes, {
        'fastify.root': '@fastify/otel',
        'http.route': '/',
        'url.path': '/',
        'http.request.method': 'GET',
        'http.response.status_code': 500
      })
      assert.equal(preHandler.name, 'preHandler - fastify -> @fastify/otel')
      assert.deepStrictEqual(preHandler.attributes, {
        'fastify.type': 'hook',
        'hook.callback.name': 'anonymous',
        'hook.name': 'fastify -> @fastify/otel - preHandler'
      })
      assert.equal(preHandler.status.code, SpanStatusCode.ERROR)
      assert.equal(start.status.code, SpanStatusCode.ERROR)
      assert.equal(preHandler.parentSpanContext.spanId, start.spanContext().spanId)
      assert.equal(response.status, 500)
    })

    test('should keep the error description on the request span (5xx)', async t => {
      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      app.get('/', async function helloworld () {
        throw new Error('kaboom')
      })

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/`
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      const handler = spans.find(span => span.name.startsWith('handler'))
      const start = spans.find(span => span.name === 'request')

      assert.equal(spans.length, 2)
      assert.equal(response.status, 500)
      assert.deepStrictEqual(handler.status, {
        code: SpanStatusCode.ERROR,
        message: 'kaboom'
      })
      assert.deepStrictEqual(start.status, {
        code: SpanStatusCode.ERROR,
        message: 'kaboom'
      })
    })

    test('should leave the request span unset when a thrown error is a 4xx', async t => {
      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      app.get('/', async function helloworld () {
        const error = new Error('kaboom')
        error.statusCode = 400
        throw error
      })

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/`
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      const handler = spans.find(span => span.name.startsWith('handler'))
      const start = spans.find(span => span.name === 'request')

      assert.equal(response.status, 400)
      assert.deepStrictEqual(handler.status, {
        code: SpanStatusCode.ERROR,
        message: 'kaboom'
      })
      assert.equal(start.status.code, SpanStatusCode.UNSET)
      assert.equal(
        start.events.filter(event => event.name === 'exception').length,
        0
      )
    })

    // https://github.com/fastify/otel/issues/209
    // Fastify rejects the body before the route handler runs. The HTTP server
    // span for that 415 must stay unset, per the OpenTelemetry HTTP conventions.
    test('should not mark a Fastify-generated 415 as a request span error', async t => {
      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      app.post('/upload', async function upload () {
        return { ok: true }
      })

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/upload`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/octet-stream' },
          body: 'payload'
        }
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      const start = spans.find(span => span.name === 'request')
      const exceptionEvents = start.events.filter(event => event.name === 'exception')

      assert.equal(response.status, 415)
      assert.equal(start.attributes['http.response.status_code'], 415)
      assert.equal(start.status.code, SpanStatusCode.UNSET)
      assert.equal(exceptionEvents.length, 0)
    })

    test('should set an error status on a 5xx reply that did not throw', async t => {
      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      app.get('/', async function helloworld (request, reply) {
        return reply.code(500).send('not an exception')
      })

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/`
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      const start = spans.find(span => span.name === 'request')

      assert.equal(response.status, 500)
      assert.deepStrictEqual(start.status, { code: SpanStatusCode.ERROR })
    })

    test('should create named span (404)', async t => {
      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      app.get('/', async function helloworld () {
        return 'hello world'
      })

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/`,
        { method: 'POST' }
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      const [start] = spans

      assert.equal(response.status, 404)
      assert.equal(spans.length, 1)
      assert.deepStrictEqual(start.attributes, {
        'fastify.root': '@fastify/otel',
        'url.path': '/',
        'http.request.method': 'POST',
        'http.response.status_code': 404
      })
      assert.equal(start.status.code, SpanStatusCode.UNSET)
    })

    test('should create named span (404 - customized)', async t => {
      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      app.setNotFoundHandler(async function notFoundHandler (request, reply) {
        reply.code(404).send('not found')
      })

      app.get('/', async function helloworld () {
        return 'hello world'
      })

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/`,
        { method: 'POST' }
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      const [start, fof] = spans

      assert.equal(response.status, 404)
      assert.equal(spans.length, 2)
      assert.deepStrictEqual(start.attributes, {
        'fastify.root': '@fastify/otel',
        'url.path': '/',
        'http.request.method': 'POST',
        'http.response.status_code': 404
      })
      assert.equal(fof.name, 'notFoundHandler - notFoundHandler')
      assert.deepStrictEqual(fof.attributes, {
        'hook.name': 'fastify -> @fastify/otel - not-found-handler',
        'fastify.type': 'hook',
        'hook.callback.name': 'notFoundHandler'
      })
    })

    test('should create named span (404 - customized with hooks)', async t => {
      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      app.setNotFoundHandler(
        {
          preHandler (request, reply, done) {
            done()
          },
          preValidation (request, reply, done) {
            done()
          }
        },
        async function notFoundHandler (request, reply) {
          reply.code(404).send('not found')
        }
      )

      app.get(
        '/',
        {
          schema: {
            headers: {
              type: 'object',
              properties: {
                'x-foo': { type: 'string' }
              }
            }
          }
        },
        async function helloworld () {
          return 'hello world'
        }
      )

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/`,
        { method: 'POST' }
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      const [preHandler, preValidation, start, fof] = spans

      assert.equal(response.status, 404)
      assert.equal(spans.length, 4)
      assert.deepStrictEqual(start.attributes, {
        'fastify.root': '@fastify/otel',
        'url.path': '/',
        'http.request.method': 'POST',
        'http.response.status_code': 404
      })
      assert.deepStrictEqual(preHandler.attributes, {
        'hook.name':
          'fastify -> @fastify/otel - not-found-handler - preHandler',
        'fastify.type': 'hook',
        'hook.callback.name': 'preHandler'
      })
      assert.deepStrictEqual(preValidation.attributes, {
        'hook.name':
          'fastify -> @fastify/otel - not-found-handler - preValidation',
        'fastify.type': 'hook',
        'hook.callback.name': 'preValidation'
      })
      assert.deepStrictEqual(fof.attributes, {
        'hook.name': 'fastify -> @fastify/otel - not-found-handler',
        'fastify.type': 'hook',
        'hook.callback.name': 'notFoundHandler'
      })
      assert.equal(fof.parentSpanContext.spanId, start.spanContext().spanId)
      assert.equal(preValidation.parentSpanContext.spanId, start.spanContext().spanId)
      assert.equal(preHandler.parentSpanContext.spanId, start.spanContext().spanId)
    })

    test('should create named span (404 - customized with hooks)', async t => {
      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      app.setNotFoundHandler(
        {
          preHandler: function preHandler (request, reply, done) {
            done()
          },
          preValidation: function preValidation (request, reply, done) {
            done()
          }
        },
        async function notFoundHandler (request, reply) {
          reply.code(404).send('not found')
        }
      )

      app.get(
        '/',
        {
          schema: {
            headers: {
              type: 'object',
              properties: {
                'x-foo': { type: 'string' }
              }
            }
          }
        },
        async function helloworld () {
          return 'hello world'
        }
      )

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/`,
        { method: 'POST' }
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      const [preHandler, preValidation, start, fof] = spans

      assert.equal(response.status, 404)
      assert.equal(spans.length, 4)
      assert.deepStrictEqual(start.attributes, {
        'fastify.root': '@fastify/otel',
        'url.path': '/',
        'http.request.method': 'POST',
        'http.response.status_code': 404
      })
      assert.deepStrictEqual(preHandler.attributes, {
        'hook.name':
          'fastify -> @fastify/otel - not-found-handler - preHandler',
        'fastify.type': 'hook',
        'hook.callback.name': 'preHandler'
      })
      assert.deepStrictEqual(preValidation.attributes, {
        'hook.name':
          'fastify -> @fastify/otel - not-found-handler - preValidation',
        'fastify.type': 'hook',
        'hook.callback.name': 'preValidation'
      })
      assert.deepStrictEqual(fof.attributes, {
        'hook.name': 'fastify -> @fastify/otel - not-found-handler',
        'fastify.type': 'hook',
        'hook.callback.name': 'notFoundHandler'
      })
      assert.equal(fof.parentSpanContext.spanId, start.spanContext().spanId)
      assert.equal(preValidation.parentSpanContext.spanId, start.spanContext().spanId)
      assert.equal(preHandler.parentSpanContext.spanId, start.spanContext().spanId)
    })

    test('should create named spans for 404 hooks declared as arrays', async t => {
      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      app.setNotFoundHandler(
        {
          preHandler: [
            function preHandlerOne (request, reply, done) {
              done()
            },
            function preHandlerTwo (request, reply, done) {
              done()
            }
          ],
          preValidation: [
            function preValidationOne (request, reply, done) {
              done()
            },
            function preValidationTwo (request, reply, done) {
              done()
            }
          ]
        },
        async function notFoundHandler (request, reply) {
          reply.code(200).send('missing')
        }
      )

      const response = await app.inject({
        method: 'GET',
        url: '/missing'
      })

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      const hookCallbackNames = spans
        .map(span => span.attributes['hook.callback.name'])
        .filter(Boolean)
        .sort()

      assert.equal(response.statusCode, 200)
      assert.equal(response.body, 'missing')
      assert.equal(spans.length, 6)
      assert.deepStrictEqual(hookCallbackNames, [
        'notFoundHandler',
        'preHandlerOne',
        'preHandlerTwo',
        'preValidationOne',
        'preValidationTwo'
      ])
    })

    test('should create span when the handler is overriden', async t => {
      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      app.addHook('onRoute', (routeOptions) => {
        const { handler } = routeOptions

        routeOptions.handler = function (...args) {
          return handler.call(this, ...args)
        }
      })

      app.get('/', async function helloworld () {
        return 'hello world'
      })

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/`
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      const [end, start] = spans

      assert.deepStrictEqual(start.attributes, {
        'fastify.root': '@fastify/otel',
        'http.route': '/',
        'url.path': '/',
        'http.request.method': 'GET',
        'http.response.status_code': 200
      })
      assert.deepStrictEqual(end.attributes, {
        'hook.name': 'fastify -> @fastify/otel - route-handler',
        'fastify.type': 'request-handler',
        'http.route': '/',
        'hook.callback.name': 'helloworld'
      })
      assert.equal(end.parentSpanContext.spanId, start.spanContext().spanId)
      assert.equal(response.status, 200)
      assert.equal(await response.text(), 'hello world')
    })

    test('should create span when wrapped handler is invoked as (socket, request)', async t => {
      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      app.addHook('onRoute', (routeOptions) => {
        const { handler } = routeOptions

        routeOptions.handler = function websocketLikeHandler (request, _reply) {
          const socket = { readyState: 1 }
          return handler.call(this, socket, request)
        }
      })

      app.get('/', async function wsHandler (_socket, request) {
        assert.equal(request.method, 'GET')
        return 'hello world'
      })

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/`
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      const [end, start] = spans

      assert.equal(spans.length, 2)
      assert.deepStrictEqual(start.attributes, {
        'fastify.root': '@fastify/otel',
        'http.route': '/',
        'url.path': '/',
        'http.request.method': 'GET',
        'http.response.status_code': 200
      })
      assert.deepStrictEqual(end.attributes, {
        'hook.name': 'fastify -> @fastify/otel - route-handler',
        'fastify.type': 'request-handler',
        'http.route': '/',
        'hook.callback.name': 'wsHandler'
      })
      assert.equal(end.parentSpanContext.spanId, start.spanContext().spanId)
      assert.equal(response.status, 200)
      assert.equal(await response.text(), 'hello world')
    })

    test('should fallback when wrapped handler is invoked without request argument', async t => {
      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      app.addHook('onRoute', (routeOptions) => {
        const { handler } = routeOptions

        routeOptions.handler = function callWithoutRequest (_request, _reply) {
          return handler.call(this)
        }
      })

      app.get('/', async function wsHandlerWithoutRequest () {
        return 'hello world'
      })

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/`
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      const [start] = spans

      assert.equal(spans.length, 1)
      assert.deepStrictEqual(start.attributes, {
        'fastify.root': '@fastify/otel',
        'http.route': '/',
        'url.path': '/',
        'http.request.method': 'GET',
        'http.response.status_code': 200
      })
      assert.equal(response.status, 200)
      assert.equal(await response.text(), 'hello world')
    })

    test('should end spans upon error', async t => {
      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      app.get(
        '/',
        {
          errorHandler: function errorHandler (error, request, reply) {
            throw error
          }
        },
        async function helloworld () {
          throw new Error('error')
        }
      )

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/`
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      const [end, start] = spans

      assert.equal(spans.length, 2)
      assert.deepStrictEqual(start.attributes, {
        'fastify.root': '@fastify/otel',
        'http.route': '/',
        'url.path': '/',
        'http.request.method': 'GET',
        'http.response.status_code': 500
      })
      assert.deepStrictEqual(end.attributes, {
        'hook.name': 'fastify -> @fastify/otel - route-handler',
        'fastify.type': 'request-handler',
        'http.route': '/',
        'hook.callback.name': 'helloworld'
      })
      assert.equal(start.status.code, SpanStatusCode.ERROR)
      assert.equal(end.parentSpanContext.spanId, start.spanContext().spanId)
      assert.equal(response.status, 500)
      assert.deepStrictEqual(await response.json(), {
        statusCode: 500,
        error: 'Internal Server Error',
        message: 'error'
      })
    })

    test('should end spans upon error (with hook)', async t => {
      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      app.get(
        '/',
        {
          onError: function decorated (_request, _reply, _error, done) {
            done()
          },
          errorHandler: function errorHandler (error, request, reply) {
            throw error
          }
        },
        async function helloworld () {
          throw new Error('error')
        }
      )

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/`
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      const [end, start, error] = spans

      assert.equal(spans.length, 3)
      assert.deepStrictEqual(start.attributes, {
        'fastify.root': '@fastify/otel',
        'http.route': '/',
        'url.path': '/',
        'http.request.method': 'GET',
        'http.response.status_code': 500
      })
      assert.deepStrictEqual(error.attributes, {
        'fastify.type': 'route-hook',
        'hook.callback.name': 'decorated',
        'hook.name': 'fastify -> @fastify/otel - route -> onError',
        'http.route': '/',
      })
      assert.deepStrictEqual(end.attributes, {
        'hook.name': 'fastify -> @fastify/otel - route-handler',
        'fastify.type': 'request-handler',
        'http.route': '/',
        'hook.callback.name': 'helloworld'
      })
      assert.equal(end.parentSpanContext.spanId, start.spanContext().spanId)
      assert.equal(response.status, 500)
      assert.deepStrictEqual(await response.json(), {
        statusCode: 500,
        error: 'Internal Server Error',
        message: 'error'
      })
    })

    test('should end spans upon error (with hook [array])', async t => {
      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      app.get(
        '/',
        {
          onError: [
            function decorated (_request, _reply, _error, done) {
              done()
            },
            function decorated2 (_request, _reply, _error, done) {
              done()
            }
          ],
          errorHandler: function errorHandler (error, request, reply) {
            throw error
          }
        },
        async function helloworld () {
          throw new Error('error')
        }
      )

      await app.listen()

      after(() => app.close())

      const response = await fetch(
        `http://localhost:${app.server.address().port}/`
      )

      const spans = memoryExporter
        .getFinishedSpans()
        .filter(span => span.instrumentationScope.name === '@fastify/otel')

      const [end, start, error2, error] = spans

      assert.equal(spans.length, 4)
      assert.deepStrictEqual(start.attributes, {
        'fastify.root': '@fastify/otel',
        'http.route': '/',
        'url.path': '/',
        'http.request.method': 'GET',
        'http.response.status_code': 500
      })
      assert.deepStrictEqual(error.attributes, {
        'fastify.type': 'route-hook',
        'hook.callback.name': 'decorated',
        'hook.name': 'fastify -> @fastify/otel - route -> onError',
        'http.route': '/'
      })
      assert.deepStrictEqual(error2.attributes, {
        'fastify.type': 'route-hook',
        'hook.callback.name': 'decorated2',
        'hook.name': 'fastify -> @fastify/otel - route -> onError',
        'http.route': '/'
      })
      assert.deepStrictEqual(end.attributes, {
        'hook.name': 'fastify -> @fastify/otel - route-handler',
        'fastify.type': 'request-handler',
        'http.route': '/',
        'hook.callback.name': 'helloworld'
      })
      assert.equal(end.parentSpanContext.spanId, start.spanContext().spanId)
      assert.equal(response.status, 500)
      assert.deepStrictEqual(await response.json(), {
        statusCode: 500,
        error: 'Internal Server Error',
        message: 'error'
      })
    })

    test('should return the Fastify instance from the patched `addHook`', async t => {
      const app = Fastify()
      const plugin = instrumentation.plugin()

      await app.register(plugin)

      const instance = app.addHook('onRequest', function onRequest () {})

      assert.equal(instance, app)
    })
  })

  describe('Encapulated Context', () => {
    describe('Instrumentation#disabled', () => {
      test('should not create spans if disabled', async t => {
        before(() => {
          contextManager.enable()
        })

        after(() => {
          contextManager.disable()
          spanProcessor.forceFlush()
          memoryExporter.reset()
          instrumentation.disable()
          httpInstrumentation.disable()
        })

        const app = Fastify()
        const plugin = instrumentation.plugin()

        await app.register(plugin)

        await app.register(function plugin (instance, _opts, done) {
          instance.get('/', async (request, reply) => 'hello world')
          done()
        })

        instrumentation.disable()

        const response = await app.inject({
          method: 'GET',
          url: '/'
        })

        const spans = memoryExporter
          .getFinishedSpans()
          .find(span => span.instrumentationScope.name === '@fastify/otel')

        assert.ok(spans == null)
        assert.equal(response.statusCode, 200)
        assert.equal(response.body, 'hello world')
      })
    })

    describe('Instrumentation#enabled', () => {
      beforeEach(() => {
        instrumentation.enable()
        httpInstrumentation.enable()
        contextManager.enable()
      })

      afterEach(() => {
        contextManager.disable()
        instrumentation.disable()
        httpInstrumentation.disable()
        spanProcessor.forceFlush()
        memoryExporter.reset()
      })

      test('should create anonymous span (simple case)', async t => {
        const app = Fastify()
        const plugin = instrumentation.plugin()

        await app.register(plugin)

        await app.register(function plugin (instance, _opts, done) {
          instance.get('/', async (request, reply) => 'hello world')
          done()
        })

        await app.listen()

        after(() => app.close())

        const response = await fetch(
          `http://localhost:${app.server.address().port}/`
        )

        const spans = memoryExporter
          .getFinishedSpans()
          .filter(span => span.instrumentationScope.name === '@fastify/otel')

        const [end, start] = spans

        assert.equal(spans.length, 2)
        assert.deepStrictEqual(start.attributes, {
          'fastify.root': '@fastify/otel',
          'http.route': '/',
          'url.path': '/',
          'http.request.method': 'GET',
          'http.response.status_code': 200
        })
        assert.equal(end.name, 'handler - plugin')
        assert.deepStrictEqual(end.attributes, {
          'hook.name': 'plugin - route-handler',
          'fastify.type': 'request-handler',
          'http.route': '/',
          'hook.callback.name': 'anonymous'
        })
        assert.equal(response.status, 200)
        assert.equal(await response.text(), 'hello world')
      })

      test('should create named span (simple case)', async t => {
        const app = Fastify()
        const plugin = instrumentation.plugin()

        await app.register(async function nested (instance, _opts) {
          await instance.register(plugin)

          instance.get('/', async function helloworld () {
            return 'hello world'
          })
        })

        await app.listen()

        after(() => app.close())

        const response = await fetch(
          `http://localhost:${app.server.address().port}/`
        )

        const spans = memoryExporter
          .getFinishedSpans()
          .filter(span => span.instrumentationScope.name === '@fastify/otel')

        const [end, start] = spans

        assert.equal(spans.length, 2)
        assert.deepStrictEqual(start.attributes, {
          'fastify.root': '@fastify/otel',
          'http.route': '/',
          'url.path': '/',
          'http.request.method': 'GET',
          'http.response.status_code': 200
        })
        assert.equal(end.name, 'handler - helloworld')
        assert.deepStrictEqual(end.attributes, {
          'hook.name': 'nested -> @fastify/otel - route-handler',
          'fastify.type': 'request-handler',
          'http.route': '/',
          'hook.callback.name': 'helloworld'
        })
        assert.equal(end.parentSpanContext.spanId, start.spanContext().spanId)
        assert.equal(response.status, 200)
        assert.equal(await response.text(), 'hello world')
      })

      test('should create span for different hooks (patched)', async t => {
        const app = Fastify()
        const plugin = instrumentation.plugin()

        await app.register(plugin)

        await app.register(function nested (instance, _opts, done) {
          instance.get(
            '/',
            {
              onSend: function onSend (request, reply, payload, done) {
                done(null, payload)
              }
            },
            async function helloworld () {
              return 'hello world'
            }
          )

          instance.addHook('preValidation', function (request, reply, done) {
            done()
          })

          // Should not be patched
          instance.addHook('onReady', function (done) {
            done()
          })

          done()
        })

        await app.listen()

        after(() => app.close())

        const response = await fetch(
          `http://localhost:${app.server.address().port}/`
        )

        const spans = memoryExporter
          .getFinishedSpans()
          .filter(span => span.instrumentationScope.name === '@fastify/otel')

        const [preValidation, end, start, onReq1] = spans

        assert.equal(spans.length, 4)
        assert.deepStrictEqual(start.attributes, {
          'fastify.root': '@fastify/otel',
          'http.route': '/',
          'url.path': '/',
          'http.request.method': 'GET',
          'http.response.status_code': 200
        })
        assert.equal(onReq1.name, 'onSend - onSend')
        assert.deepStrictEqual(onReq1.attributes, {
          'fastify.type': 'route-hook',
          'hook.callback.name': 'onSend',
          'hook.name': 'nested - route -> onSend',
          'http.route': '/'
        })
        assert.equal(preValidation.name, 'preValidation - nested')
        assert.deepStrictEqual(preValidation.attributes, {
          'fastify.type': 'hook',
          'hook.callback.name': 'anonymous',
          'hook.name': 'nested - preValidation'
        })
        assert.equal(end.name, 'handler - helloworld')
        assert.deepStrictEqual(end.attributes, {
          'hook.name': 'nested - route-handler',
          'fastify.type': 'request-handler',
          'http.route': '/',
          'hook.callback.name': 'helloworld'
        })
        assert.equal(end.parentSpanContext.spanId, start.spanContext().spanId)
        assert.equal(response.status, 200)
        assert.equal(await response.text(), 'hello world')
      })

      test('should respect context (error scenario)', async t => {
        const app = Fastify()
        const plugin = instrumentation.plugin()

        await app.register(async function nested (instance, _opts) {
          await instance.register(plugin)
          instance.get('/', async function helloworld () {
            return 'hello world'
          })
        })

        // If registered under encapsulated context, hooks should be registered
        // under the encapsulated context
        app.addHook('preHandler', function (request, reply, done) {
          throw new Error('error')
        })

        await app.listen()

        after(() => app.close())

        const response = await fetch(
          `http://localhost:${app.server.address().port}/`
        )

        const spans = memoryExporter
          .getFinishedSpans()
          .filter(span => span.instrumentationScope.name === '@fastify/otel')

        const [start] = spans

        assert.equal(spans.length, 1)
        assert.deepStrictEqual(start.attributes, {
          'fastify.root': '@fastify/otel',
          'http.route': '/',
          'url.path': '/',
          'http.request.method': 'GET',
          'http.response.status_code': 500
        })
        assert.equal(response.status, 500)
      })

      test('#12 - should respect nested context', async t => {
        const app = Fastify()
        const plugin = instrumentation.plugin()

        await app.register(plugin)

        app.register(function nested (instance, _opts, done) {
          instance.get('/', async function helloworld () {
            return 'hello world'
          })

          instance.addHook('preValidation', function (request, reply, done) {
            done()
          })

          instance.register(
            function nested2 (nestedinstance2, _opts, done) {
              nestedinstance2.addHook(
                'preHandler',
                function (request, reply, done) {
                  // eslint-disable-next-line no-throw-literal
                  throw { statusCode: 500, message: 'error' }
                }
              )

              nestedinstance2.get('/', () => 'helloworld')

              done()
            },
            { prefix: '/nested2' }
          )

          // Should not be patched
          instance.addHook('onReady', function (done) {
            done()
          })

          done()
        })

        await app.listen()

        after(() => app.close())

        const response = await fetch(
          `http://localhost:${app.server.address().port}/`
        )
        const response2 = await fetch(
          `http://localhost:${app.server.address().port}/nested2`
        )

        const spans = memoryExporter
          .getFinishedSpans()
          .filter(span => span.instrumentationScope.name === '@fastify/otel')

        const [preValidation, start, end, preHandler2, end2, preValidation2] =
          spans

        assert.equal(spans.length, 6)
        assert.deepStrictEqual(preValidation.attributes, {
          'fastify.type': 'hook',
          'hook.callback.name': 'anonymous',
          'hook.name': 'nested - preValidation'
        })
        assert.deepStrictEqual(end.attributes, {
          'fastify.root': '@fastify/otel',
          'http.route': '/',
          'url.path': '/',
          'http.request.method': 'GET',
          'http.response.status_code': 200
        })
        assert.deepStrictEqual(start.attributes, {
          'hook.name': 'nested - route-handler',
          'fastify.type': 'request-handler',
          'http.route': '/',
          'hook.callback.name': 'helloworld'
        })
        assert.deepStrictEqual(preHandler2.attributes, {
          'hook.name': 'nested2 - preHandler',
          'fastify.type': 'hook',
          'hook.callback.name': 'anonymous'
        })
        assert.deepStrictEqual(end2.attributes, {
          'fastify.root': '@fastify/otel',
          'http.route': '/nested2',
          'url.path': '/nested2',
          'http.request.method': 'GET',
          'http.response.status_code': 500
        })
        assert.deepStrictEqual(preValidation2.attributes, {
          'hook.name': 'nested - preValidation',
          'fastify.type': 'hook',
          'hook.callback.name': 'anonymous'
        })

        assert.equal(start.parentSpanContext.spanId, end.spanContext().spanId)
        assert.equal(response.status, 200)
        assert.equal(await response.text(), 'hello world')
        assert.equal(response2.status, 500)
        assert.deepStrictEqual(await response2.json(), { message: 'error', statusCode: 500 })
      })

      test('should respect context (error scenario)', async t => {
        const app = Fastify()
        const plugin = instrumentation.plugin()

        await app.register(async function nested (instance, _opts) {
          await instance.register(plugin)
          instance.get('/', async function helloworld () {
            return 'hello world'
          })
        })

        // If registered under encapsulated context, hooks should be registered
        // under the encapsulated context
        app.addHook('preHandler', function (request, reply, done) {
          throw new Error('error')
        })

        await app.listen()

        after(() => app.close())

        const response = await fetch(
          `http://localhost:${app.server.address().port}/`
        )

        const spans = memoryExporter
          .getFinishedSpans()
          .filter(span => span.instrumentationScope.name === '@fastify/otel')

        const [start] = spans

        assert.equal(spans.length, 1)
        assert.deepStrictEqual(start.attributes, {
          'fastify.root': '@fastify/otel',
          'http.route': '/',
          'url.path': '/',
          'http.request.method': 'GET',
          'http.response.status_code': 500
        })
        assert.equal(response.status, 500)
      })
    })
  })
})
