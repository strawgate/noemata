# Astronomy Shop — service dashboards

Business-first dashboards for the [OpenTelemetry demo](https://opentelemetry.io/docs/demo/)'s
high-value services, built on `@opentelemetry/views/*`. Each service page is a
**concrete route override** inside the pack namespace — it shadows the generic
`@opentelemetry/services/{ServiceName}` page for that service with a curated
tab set: the business view _is_ the Overview, entity listings and pages hang
off it, and only the generic tabs that matter for that service remain.

| Route                                                          | Default tab answers                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `otel-demo`                                                    | Hub, product-owner first: sales + customer-experience KPI strips (paired, sparklines, CWV tints), four correlation charts on one clock, the browser shopper journey funnel, top products and page mix, what-moved (two-proportion σ) beside the flag table, and a shop-scoped service map |
| `@opentelemetry/services/checkout`                             | The order pipeline: completed / failure rate / orders-to-Kafka / failed publishes, why checkouts fail, the 7-dependency fan-out (rows link to each dependency), the Kafka publish leg. Revenue and AOV live on the hub, not here                                                          |
| `@opentelemetry/services/payment`                              | Charge approval rate, amount approved, failure digest, card/loyalty mix                                                                                                                                                                                                                   |
| `@opentelemetry/services/product-catalog`                      | Traffic by call, products failing lookups (`productCatalogFailure` names its target product; rows link to product pages), catalog-size tile, flags                                                                                                                                        |
| `@opentelemetry/services/recommendation`                       | Cache on/off behaviour (`recommendationCacheFailure`), fetched vs recommended, latency                                                                                                                                                                                                    |
| `@opentelemetry/services/ad`                                   | Targeted vs random responses, targeting misses, categories, JVM CPU + windowed GC (`adHighCpu`/`adManualGc`)                                                                                                                                                                              |
| `@opentelemetry/services/currency`                             | Conversion volume by call and pair, SDK counter cross-check                                                                                                                                                                                                                               |
| `@opentelemetry/services/shipping`                             | Quotes vs shipments (a conversion proxy), cost/items distributions, destinations, the PHP quote-service call                                                                                                                                                                              |
| `@opentelemetry/services/fraud-detection`                      | Orders published vs consumed, JMX consumer lag / fetch latency / poll idle, recent checks                                                                                                                                                                                                 |
| `@opentelemetry/services/checkout/orders`                      | Every order in the window with value/items/tracking, row-linking into the order pages; value and cart-size distributions                                                                                                                                                                  |
| `@opentelemetry/services/checkout/orders/{OrderId}`            | One order: facts, lifecycle stages (placed → charged → shipped → published → screened → emailed) extracted from its single cross-service trace, and the full waterfall. 7-day id lookup                                                                                                   |
| `@opentelemetry/services/product-catalog/products`             | Every product with lookups/errors/latency, row-linking into the product pages; failing products                                                                                                                                                                                           |
| `@opentelemetry/services/product-catalog/products/{ProductId}` | One product: lookups/errors/latency vs the comparison window, outcome trend, recent failed lookups. 7-day facts lookup                                                                                                                                                                    |

**Entities are routes, tabs are perspectives** (the `@coding/claude_code`
pack's structure): every entity noun gets a listing route with the entity
page beneath it, and a service page's tabs are ways of looking at the
service — Overview (the business view), then only the generic perspectives
that pull weight, via `@block/use` of
`services/{ServiceName}/backend.templates.json` — e.g. ad keeps Runtime
(its JVM scenario panels stacked above the generic runtime), payment
keeps Runtime for the Node event-loop and V8 heap, currency drops
Runtime entirely (C++, no runtime metrics). Every concrete page keeps the
Profile tab (`tabs/profile.templates.json#/block/body`), and its frame imports
`profiles` from `@opentelemetry/views/profiles`. Overview links into the
listings (`All orders →`); `?tab=` deep links to a dropped tab fall
back to Overview.

## Concrete route overrides — the rules

The files live at `@frames/@opentelemetry/services/<name>/index.frame.json` in
this project's workspace (they are **not** shipped by the pack):

- **Static beats parameterized.** The route trie matches a concrete
  `services/payment` over `services/{ServiceName}` from every entry point —
  URL, `@block/link`, `@block/frame`, CLI `run`. Shadowing is total: the
  parameterized page is unreachable for that service, which is why each
  override absorbs the generic tabs. Deeper paths
  (`services/payment/operations/{Operation}`) still fall through to the
  parameterized subtree.
- **Declare no `params`.** A concrete override introduces no dynamic segment,
  so declaring `params` is a `param_not_in_path` validation error — yet the
  route still binds `ServiceName` from the path and **view auto-scoping
  applies** (verified: an unscoped `entry_requests` query on
  `services/payment` returns only `payment`). That is what lets the pack's
  backend templates render correctly here. Entity pages beneath an override
  (`checkout/orders/{OrderId}`) get **both** bindings: the chain binds
  `ServiceName` at the static segment and the leaf binds its own param.
- **Auto-scope stamps every directly-referenced table — column or not.** A
  route param is stamped onto each table a query references by name; a table
  _without_ that column fails hard (`Unknown expression identifier OrderId`),
  it is not skipped. So on an entity page, any query over a table that
  doesn't carry the param's column must go through a
  `"disable_auto_scope": true` table (`journey_spans` on the order page).
  The same escape hatch covers tables deliberately scoped to _another_
  service: fraud-detection's `order_publishes` reads checkout's producer
  spans for the published-vs-consumed overlay — one plot's marks all resolve
  in one frame context, so a `@block/frame` embed (which is the right idiom
  for a standalone cross-service panel) cannot express it.
- **The integration install never prunes them.** Pack install is manifest-driven (source ∪
  recorded manifest) and never lists the install directory, so user-added
  files inside `@frames/@opentelemetry/` survive `noemata integration reinstall`.
  `noemata rm` deletes all of `@frames/` — git is the safety net.
- **Git tracking needs the carve-out.** Pack contents are ignored at two
  layers — the repo root ignores `**/@frames/@*/**` (directories kept
  traversable so deeper rules can re-include), and the project's managed
  `.gitignore` block ignores `@frames/@*/**` with only `*.overrides.json`
  re-included. The rules appended after the managed block re-include exactly
  these pages; adding one means adding its `!…/**` line. Override files are
  the sanctioned edit for frames the pack _ships_ — a new concrete route
  cannot be an override (an overlay needs a base file beside it), which is
  why these are full frames plus the carve-out.

## Verified data facts these pages rely on

- **Service names have no `service` suffix** (`checkout`, `payment`, …). There
  is **no cart service in this deployment** — cart calls appear only as
  checkout's outbound `oteldemo.CartService/*` client spans.
- **Money attributes are cents**: `demo.order.amount`, `demo.shipping.amount`,
  `demo.payment.amount`, `demo.shipping.cost.total` (verified: avg charge
  5,580 = $55.80, avg quote 978 = $9.78, cross-checked against catalog
  prices). Every currency-formatted scalar divides by 100.
- **Checkout** (`oteldemo.CheckoutService/PlaceOrder` entry spans): every
  attempt carries `demo.cart.items.count` /
  `demo.user_context.selected_currency`; only _completed_ orders carry
  `demo.order.id` / `demo.order.amount` / `demo.shipping.amount` /
  `demo.shipping.tracking.id` — so "completed" is `OrderId != ''`, never
  `NOT IsError` (`IsError` is NULL on non-erroring gRPC spans). Kafka leg:
  `orders publish` producer spans with `messaging.kafka.*` attrs.
- **Payment**: successful `grpc.oteldemo.PaymentService/Charge` server
  spans carry `demo.payment.charged = 'true'` plus
  `demo.payment.{amount, card_type, card_valid}` and
  `demo.user_context.loyalty_level`. Failures set the gRPC status to
  `Error` with `rpc.grpc.status_code = 4` (DEADLINE_EXCEEDED is the
  default upstream failure mode), so `IsError` catches them directly.
  Charge volumes are much lower and failure rates near zero without a
  feature flag enabled; the fork-era injected failures (unset status +
  `grpc.error_name`, `Error: Visa cache full…` span names,
  `app.memory` heap attr) are gone in upstream 3.0.0.
- **Flag span events exist on cart, checkout, product-catalog and
  recommendation** (in 3.0.0 cart added `cartFailure` /
  `failedReadinessProbe`). Not every flag fires in a given window — most
  ship default-off. For fleet flag state the hub reads the span events
  themselves (via `services/shop.templates.json#/block/service_flags`)
  rather than a flagd metric; flagd exposes only
  `traces.span.metrics.calls` in this deployment.
- **Cumulative counters everywhere**:
  `demo.exchange.conversions_counter`, `quotes`, `jvm.gc.duration`
  (histogram Count/Sum) — always window-delta per series, never
  `sum(Value)`.
- **Load-generator constants** (called out in panel descriptions):
  currency conversions start from USD, mostly `USD → CHF`, with smaller
  `USD → USD` and `USD → CAD` shares. Shipments
  go to one ZIP, and it browses the 10-product catalog roughly
  uniformly.
- **Kafka consumer JMX** rides on `fraud-detection` — gauges
  (`kafka.consumer.records_lag`, `fetch_latency_avg`, `poll_idle_ratio_avg`,
  `last_poll_seconds_ago`) via the pack's `kafka_consumer` stream.

## Conventions

- Each page defines **semantic derived streams** in its view
  (`place_orders`, `charges`, `ship_quotes`, `order_checks`, …) — service +
  operation scoping lives in the view `where`, panels stay declarative.
- Outcome splits emit `Ok` / `Error` values to match the pack's `outcome`
  palette.
- Every trace-carrying row reuses the pack's
  `opentelemetry.templates.json#/block/trace_waterfall_hop` peek.
- KPI stats are `@expr/paired_query` against the comparison window at
  `resolution: "low"` with `series: {"mark": "line"}` sparklines
  (bar sparks render the paired background as a second bar per bucket —
  unreadable at tile size); failure-ish stats set `polarity: "negative"`.
- The span-event flags table is one shared partial —
  `services/shop.templates.json#/block/service_flags`, parameterized by
  `service`/`title`/`empty`/`description` — consumed by checkout,
  product-catalog and recommendation. New pack-namespace files need their
  own `!…` line in the project `.gitignore` carve-out.
- Validate with
  `noemata validate --files '@frames/@opentelemetry/services/**' --online`;
  inspect costs with
  `noemata run '@opentelemetry/services/<name>' --window 24h`.

Payment spans have no currency attribute. The payment page formats the amount
as USD and does not display a currency column.
