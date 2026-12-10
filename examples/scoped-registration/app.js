import Fastify from 'fastify'
import { fastifyOtelInstrumentation } from './otel.js'

const app = Fastify()

// Not instrumented: the plugin is not registered on the root instance
app.get('/', () => 'hello world')

app.register(async function api (instance) {
  // Await the registration before defining the routes of this context
  await instance.register(fastifyOtelInstrumentation.plugin())

  // Only the routes of this context and of its children are instrumented
  instance.get('/', () => 'hello from the api')
  instance.register(async function users (child) {
    child.get('/', () => [])
  }, { prefix: '/users' })
}, { prefix: '/api' })

// Not instrumented either: sibling contexts do not inherit the plugin
app.register(async function internal (instance) {
  instance.get('/', () => 'Up!')
}, { prefix: '/internal' })

await app.listen({ port: Number(process.env.PORT ?? 3000) })
