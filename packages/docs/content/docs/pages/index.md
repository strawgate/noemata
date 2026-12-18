---
title: 'Pages'
description: 'A page is a tree of blocks and reactive expressions that turns a frame view into an interactive UI.'
---

A **page** (`*.page.json`) is the visual surface of a route. Sitting beside a [frame](../frames/index.md) (`*.frame.json`), it arranges **[blocks](blocks/index.md)** (`@block/*`) and feeds them with reactive **[expressions](expressions/index.md)** (`@expr/*`) that query the frame's view.

Because blocks query the frame's view by name, the data model and the presentation stay in step: the active time range, filter bar selections, and route parameters (such as `{ServiceName}`) apply to every query on the page without manual wiring.

## How a page works

A page requires a `title` — what search (`Cmd + K`) and the navigation tree list the route under — and a `page` block tree (or `routes` for a multi-section hub).

For example, `services/index.page.json` renders against `services/index.frame.json`:

```json
{
  "title": "Services",
  "page": {
    "@block/stat": {
      "title": "Active services",
      "value": { "@expr/query": "SELECT uniqExact(ServiceName) FROM traces" }
    }
  }
}
```

### Composing blocks and expressions

A page is a composable component tree:

- **Layout and navigation** (`@block/stack`, `@block/grid`, `@block/panel`, `@block/tabs`, `@block/drawer`) group related questions into cards, split an entity page into tabbed sections (`routes.children`), and open detail drawers on demand.
- **Visualizations** (`@block/plot`, `@block/table`, `@block/stat`, `@block/graph`, `@block/waterfall`, `@block/treemap`, `@block/waffle`, `@block/flamegraph`) render time series, heatmaps, topology graphs, trace waterfalls, profiles, and rich tables where cells can contain sparklines, badges, and peek triggers.
- **Inputs and shared state** (`@block/query_bar`, `@block/field_filter`, `@block/facet`, `@block/switch`, `@expr/state`, `@expr/url_state`) let the reader filter, switch metrics, or brush a time window. Because expressions are observable, changing a switch or filter re-evaluates only the queries that depend on that state.
- **Templates** (`@block/use`, `@expr/use`) package reusable blocks and expressions — either privately within a page or exported from a `*.templates.json` library.

### Interactive notebooks

When an investigation or runbook needs narrative prose alongside live data, a **[notebook](notebooks.md)** (`.md`) embeds live `block` and `sql` fences directly inside Markdown. Versioned notebooks live under `@frames/` alongside your pages; scratch notebooks live in `.local/notebooks/` for ad-hoc exploration.

## In this section

- **[Designing pages](designing-pages.md)** — deciding what belongs on a page, choosing marks for the reading task, composing UIs, and keeping panels honest.
- **[Blocks](blocks/index.md)** — the `@block/*` components for layout, visualization, inputs, content, composition, and control flow.
- **[Expressions](expressions/index.md)** — the `@expr/*` language for queries, reactive state, table transforms, and combinators.
- **[Templates & context](templates.md)** — defining reusable block and expression templates (`reference` and `partial`), parameter forms, and seeding scope with `@block/context`.
- **[Notebooks](notebooks.md)** — mixing Markdown prose with live `block` and `sql` cells.

For customizing an installed page with `.overrides.json` or `.local/` files, see **[Ownership, overlays & version control](../workspace/ownership-and-git.md#customizing-without-forking)**. For the complete schema of every block and expression, see the **[Block reference](../reference/block-reference.md)**, **[Expression reference](../reference/expression-reference.md)**, and **[Frame, view & page schema](../reference/frame-schema.md)**.
