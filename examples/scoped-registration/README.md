# Scoped registration

```sh
npm install
npm start
```

`otel.js` is the same setup as [`manual-registration`](../manual-registration). `app.js` registers the plugin with `instance.register(fastifyOtelInstrumentation.plugin())` inside an encapsulated context instead of on the root instance, so only the routes of that context and of its children create spans:

| Route | Spans |
| --- | --- |
| `/` | None, it belongs to the root instance |
| `/api`, `/api/users` | `request` and handler spans |
| `/internal` | None, it belongs to a sibling context |

Do not register the plugin on the root instance as well: Fastify throws `FST_ERR_DEC_ALREADY_PRESENT`.

The exporter uses the OTLP HTTP defaults (`http://localhost:4318/v1/traces`). Set `OTEL_EXPORTER_OTLP_ENDPOINT` or replace the exporter for your backend.
