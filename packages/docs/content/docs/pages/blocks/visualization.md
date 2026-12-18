---
title: 'Visualization'
description: 'Blocks that draw your data — plots, stats, tables, arcs, treemaps, graphs, flame graphs.'
---

Choose a visualization block based on the data or relationship you want to show:

- a **single number** (an SLO, a total, a current value) → `@block/stat`
- a **trend over time** or any X/Y relationship → `@block/plot`
- the **rows themselves**, with detail and drill-in → `@block/table`
- **part-of-whole** breakdowns → `@block/arc` (as `pie` / `donut` / `sunburst`) or `@block/treemap`
- **relationships** between entities → `@block/graph`
- a **trace or span timeline** → `@block/waterfall`
- a **profile**, with samples folded by call stack → `@block/flamegraph`
- a **change timeline** of detection events (alerts, change points, deploys) → `@block/timeline`
- a **single record's fields**, as label · value pairs → `@block/kv`
- an **agent conversation** → `@block/session`
- the **workflows** configured beside a frame, with their run history → `@block/workflows`
- a **bounded ratio** like utilisation → `@block/progress`

Each block reads an [expression](../expressions/queries.md), usually an `@expr/query`, and maps columns to visual properties by name. See the [block reference](../../reference/block-reference.md) for each block's options.

## Panels

Every visualization block renders inside a **panel** by default. The panel has a heading, optional description, border, and padding. Set panel props directly on the visualization: `title`, `icon_type`, `description`, `aside`, `link`, `gap`, `justify_content`, `width`, `height`, `padding`, `chrome`, and `content_overflow`. Do not wrap it in [`@block/panel`](layout-and-containers.md#blockpanel).

```json
{
  "@block/table": {
    "from": { "query": "SELECT service, p95 FROM latency" },
    "title": "Latency by service",
    "description": "p95 over the selected range"
  }
}
```

`icon_type` renders an icon in the header before the title, with the same names as [`@block/icon`](content-and-media.md#blockicon-and-blockbadge). `description` adds a [`@block/tooltip`](content-and-media.md#blocktooltip) icon beside the title. The text appears on hover or focus. The icon also appears with `"chrome": false` when the block has a title. Wrap non-panel blocks in `@block/tooltip` to add an explanation.

`aside` holds header controls, such as a breakdown switch, at the right end of the header. **`link`** makes the title and its icon a link. It accepts the `frame`, `frame_id`, `to`, `file`, and `ref` targets from [`@block/link`](content-and-media.md#blocklink), without a text child. Each target accepts a bare string shorthand. The title link has no trailing icon. A panel without a title has no link. If a target resolves empty, the title remains plain:

```json
{
  "@block/table": {
    "from": "services",
    "title": "Services",
    "link": { "route": "@opentelemetry/services" }
  }
}
```

Set **`"justify_content"`** to distribute free vertical space around the header and body when the panel is taller than both. It accepts the same values as `@block/column`. For example, `"center"` centres a `@block/stat` with `"height": "fill"` in a `@block/column`. The panel body takes its content height when this prop is set, so use it when the body sizes to its content. A plot then takes its content height instead of filling the panel.

Set **`"content_overflow": "fade"`** to clip a body that is taller than the panel and fade out its bottom edge. The default, `"scroll"`, scrolls the body. Pair `fade` with a button that opens the full content in a drawer, as the `+/detections` guide panel does.

Set **`"chrome": false`** to drop the card surface — no background, no border, and no inner padding — when embedding a chart inside another block (a sparkline in a cell, a chart beside text). The heading still renders if you authored one; a block with no heading props and `"chrome": false` is the bare visualization. A panel inside a drawer or another panel also drops its background and border. Its inset defaults to `none`, unless the block sets `elevatedPadding`; an authored `padding` takes precedence.

A table can use a [tagged query](../expressions/queries.md) (`{ "query": … }`) for `from`. The table adds sorting and pagination to that query before sending it to the database. Each page fetches one row more than the page size to tell whether a next page exists, so the table runs no count query and its control shows the displayed range (`21–30`) without a total. An `@expr/query` runs first and paginates the full result in memory, and its control also shows the total (`21–30 of 523`). Use it for modest results. A view-table name in `from` behaves like a tagged query and inherits the current window and filters.

A visualization accepts an optional **`id`**: a stable, unique name within the view. Use letters, digits, `_`, or `-`; the first character must be a letter or `_`. The runtime uses the id in block status and error reports. It works with `"chrome": false`. Set it on visualizations you want to identify:

```json
{
  "@block/table": {
    "id": "latency_by_service",
    "from": { "query": "SELECT service, p95 FROM latency" }
  }
}
```

Use a stable id that does not depend on query data.

For `@block/plot`, the mark is the block's input, so `id` and the panel props live **inside** it (next to `scales`) — whichever mark it is:

```json
{
  "@block/plot": {
    "line_y": { "id": "latency_over_time", "from": "spans", "y": "avg(Duration)" }
  }
}
```

The same holds for a `multi` plot — they go inside `multi`, alongside its shared `from` and `scales`:

```json
{
  "@block/plot": {
    "multi": {
      "id": "latency_percentiles",
      "title": "Latency",
      "from": "spans",
      "marks": [{ "line_y": { "y": "p50" } }, { "line_y": { "y": "p95" } }]
    }
  }
}
```

`@block/arc` works the same way: the shape (`pie` / `donut` / `sunburst`) is the block's input, so `id` and the panel props live inside that tag.

### Empty states

Every visualization has a default message for an empty result. Set `empty` to provide a message specific to the panel:

```json
{
  "@block/plot": {
    "line_y": {
      "from": "spans",
      "y": "avg(Duration)",
      "empty": "No traces from this service in the selected window."
    }
  }
}
```

`empty` can also contain a block, such as a link to setup docs or a button that widens the time range. For example, use `@block/stack` to combine a message with an action:

```json
{
  "@block/treemap": {
    "from": "spans",
    "group": "ServiceName",
    "value": "count()",
    "empty": {
      "@block/stack": {
        "direction": "column",
        "items": [
          { "@block/text": "No services are reporting yet." },
          {
            "@block/link": {
              "to": { "url": "/docs/connect-data", "text": "Connect a source" }
            }
          }
        ]
      }
    }
  }
}
```

Empty results are specific to each block: a table has no rows, an arc has no slices, a graph has no vertices, and a waterfall has no spans.

## `@block/stat`

A single number, such as request rate, error budget, or p99 latency. A stat can also show a comparison or a sparkline.

The simplest form is a value on its own:

```json
{
  "@block/stat": {
    "title": "Requests",
    "value": { "@expr/query": "SELECT count() FROM requests" }
  }
}
```

### Reading a column, and comparing

Set `from` to a query result and `value` to a column in that result. When the column is a pair, the stat shows its foreground value and the difference from its background value. [`@expr/paired_query`](../expressions/queries.md#exprpaired_query) returns this pair when you declare a `background`. A query can also select a tuple directly, for example `CAST((now, before), 'Tuple(foreground Float64, background Float64)')`.

```json
{
  "@block/context": {
    "extend": {
      "totals": {
        "@expr/paired_query": {
          "from": "requests",
          "select": { "RequestCount": "count()" },
          "resolution": "none",
          "background": { "timerange": { "transform": { "shift": "previous_period" } } }
        }
      }
    },
    "@block/stat": {
      "title": "Requests",
      "from": "totals",
      "value": "RequestCount",
      "polarity": "positive",
      "delta": "relative"
    }
  }
}
```

- **`polarity`** — which direction is good: `positive` (up, the default), `negative` (down, for error rates and latencies), or `neutral` (no judgement). It only tints the delta; it never changes the sign.
- **`delta`** — `relative` (a percentage, the default) or `absolute` (the signed difference in the metric's own format). Against a background of `0`, a nonzero value has no finite relative delta; when both values are `0`, the stat shows `0%`.
- **`label`** — the caption on the line under the number, after the delta. A stat shows the label whether or not it has a background, so it suits a caption such as `"summed over every live process"`. Leave it out for a `previous_period` background: the time picker's comparison dropdown names the comparison window, and the label would stay when the comparison is off.

A column that isn't a pair simply renders as the number, with no delta — so a page-level toggle that resolves the background away degrades to a plain stat rather than erroring.

### Sparkline

Give the paired query a `resolution` and it also draws a sparkline beside the number — with **nothing extra to author**. A bucketed paired query folds each metric's whole-window reading and its per-bucket series into the one column, so the stat takes its headline from the former and its line from the latter:

```json
{
  "@block/context": {
    "extend": {
      "totals": {
        "@expr/paired_query": {
          "from": "requests",
          "select": { "RequestCount": "count()" },
          "resolution": "low",
          "background": { "timerange": { "transform": { "shift": "previous_period" } } }
        }
      }
    },
    "@block/stat": {
      "title": "Requests",
      "from": "totals",
      "value": "RequestCount"
    }
  }
}
```

`series` only tunes what's already drawn: `mark` picks the shape (`line`, the default, `area`, or `bar`) — the background draws in the same shape, muted. A `line` or `area` background sits beneath the foreground; a `bar` background is grouped beside it instead — one pair of bars per bucket, background left — since two bar series at the same x would occlude each other. Author **`"series": false`** to read as a bare number instead — a KPI row where some tiles get a line and some don't, all reading the one paired query. To draw a sparkline from a **separate** table (say a metric you didn't put in the paired query), point `series.from` and `series.value` at it; `series.x` defaults to that table's own time axis — the bucket a timeseries query grouped on — so a shifted background overlays the foreground without a join. Set `series.color` to split the sparkline by a column. Bar and area marks stack the values; line marks draw one line per value. When you set `series.color`, also set `series.value` because the source has multiple data columns.

### Several stats in one card

A stat is a card of its own by default: its `title` is the card heading and a sparkline takes half the tile. To put several readings in one card under a shared heading, set **`"compact": true`** on each stat and stack them in a `@block/column` with `"gap": "lg"`. A compact stat's title is a small muted label close above the number, the delta and `label` share the line under the number, and the sparkline is a fixed-height strip beside them. Inside a card, a stat draws no card of its own, and a compact one also drops its padding, so it lines up with the card's heading. `compact` takes an expression, so a density control can switch it.

A compact stat with `"height": "auto"` takes its content height. To give every stat row the same height, and to line rows up across neighbouring cards, give each stat one fixed `height`, such as `"16r"`, with `"justify_content": "center"`. Put a `@block/progress` after the stats as its own item, with its label in an `xs` muted `@block/text` above the bar instead of in `prepend`, so a narrow card does not squeeze the bar. Check that the rows, the bars, and their gaps fit the card.

A stat fills its slot by default, so the stats in a fixed-height card share its height. Set `"height": "auto"` to size each one to its content and keep them together at the top.

```json
{
  "@block/panel": {
    "title": "Are users happy?",
    "@block/column": {
      "gap": "sm",
      "divider": true,
      "items": [
        {
          "@block/stat": {
            "title": "Page load p75",
            "compact": true,
            "height": "auto",
            "from": "page_loads",
            "value": "LoadP75",
            "polarity": "negative"
          }
        },
        {
          "@block/stat": {
            "title": "Live instances",
            "compact": true,
            "height": "auto",
            "from": "instances",
            "value": "InstanceCount",
            "label": { "@expr/handlebars": "{{instances.RoleLabel}}" }
          }
        }
      ]
    }
  }
}
```

To keep a bar or a note with the stat it belongs to, nest the two in their own `@block/column` inside the divided one, so the rule falls between the groups.

## `@block/plot`

The general-purpose chart, built on Observable Plot. A single chart is one **mark** — a tagged `line_y` / `bar_y` / `bar_x` / `area_y` / `cell` / `dot` / `rect` / `rule_y` / `rule_x` — that carries its own data (`from`), its channels (`x`, `y`, `color`, …), and its `scales`. Reach for a line over a [`@expr/timeseries_query`](../expressions/queries.md) for trends; a bar for categorical comparisons, adding `fx` to group bars side by side. To overlay several marks on one set of axes, wrap them in `multi` with a shared `from`/`scales`. Pair it with [`@block/crosshair`](inputs-and-controls.md) to sync one tooltip across every chart on a **time** axis, and to brush-to-zoom; a categorical chart reads out on hover by itself (see [Reading a chart on hover](#reading-a-chart-on-hover)).

Categorical legend entries, `fx` and `fy` facet labels, and string x and y tick labels omit the prefix that all of their values share, such as `cluster,namespace,` in `cluster,namespace,cart`. The prefix ends at a `/` or `,`, and each label keeps at least one segment. An authored `format` on a scale replaces this shortening for that scale. Legend menu actions use the full value, and hovering a shortened legend entry shows it. The legends of `@block/arc`, `@block/waffle`, and `@block/waterfall` shorten their categorical entries the same way.

A single line over time:

```json
{
  "@block/plot": {
    "line_y": {
      "from": { "@expr/query": "SELECT _ts, count FROM requests" },
      "x": "_ts",
      "y": "count"
    }
  }
}
```

**What a channel means depends on the `from`.** Over a **view table** the block builds the query itself, so a channel is a SQL scalar expression it puts in the `SELECT` (`"y": "avg(DurationMs)"`), selected value-as-name. Over an **already-resolved table** — a query expression, or a [context](layout-and-containers.md) key holding one — nothing is built: the channel is a **column name** read back off the result, so it has to be one of the names that query's `select` produces — including the `_ts` / `_time_bucket` scalars, when the query selected them.

Either way the mark is bound to a column of the table that came back, **by the channel's own text**. A name the table lacks binds to nothing, so rather than drawing an empty chart the mark fails with an error naming the channel and listing the columns its source does produce — the usual way in is editing a query's `select` without updating the marks that read it. `noemata test` renders your frames and reports these, so it catches them before anyone opens the page (a panel behind a tab or a `@block/case` needs a `--case` that reaches it).

A bar chart coloured by category, with a value-axis label:

```json
{
  "@block/plot": {
    "bar_y": {
      "from": { "@expr/query": "SELECT service, count FROM requests" },
      "x": "service",
      "y": "count",
      "color": "service",
      "scales": { "y": { "label": "Requests" } }
    }
  }
}
```

**`"axis": "bars"`** on a `bar_x`'s band scale draws that axis's labels on the bars themselves rather than at the frame's edge. Each label sits at its bar's value end — by default just **outside** it, moving onto the bar for the bars that run too close to the frame to leave room. `"axis": { "bars": "prefer_inside" }` inverts that: on the bar, moving out only when the text is wider than the bar itself. Either way a label is only ever missing the room it asked for, so a long tail stays readable. It's the top-list shape — a `bar_x` sorted descending with names that would otherwise eat the left margin. Each label takes whichever of the page's foreground / background contrasts better with the bar under it, over a soft halo of the other — so it survives a stack boundary changing colour mid-word, or a gridline running behind it. The axis still owns how its values read, so `format` applies; a band whose bars stack is labelled once, at the end of the stack, and a faceted bar labels each facet's own bars. A chart too short to fit its labels at all — a compact one in a narrow panel — is read [on hover](#reading-a-chart-on-hover) instead. **Horizontal bars only:** a `bar_y` reads its bands along the bottom in room it already has, and a label written across a narrow column would truncate more often than not — so only a `bar_x`'s `y` (and a `multi`'s shared `y`) accepts the anchor, and the schema rejects it anywhere else.

```json
{
  "@block/plot": {
    "bar_x": {
      "from": { "@expr/query": "SELECT endpoint, requests FROM traffic ORDER BY requests DESC" },
      "x": "requests",
      "y": "endpoint",
      "color": "endpoint",
      "scales": {
        "x": { "label": "Requests" },
        "y": { "axis": "bars" },
        "color": { "legend": false }
      }
    }
  }
}
```

Bars group side by side with **`fx`** (or `fy` on a `bar_x`), a facet channel that splits the frame into one subplot per value while every other scale stays shared. Put the group on `fx` and the series on `x`: the bars inside a group abut, and the `fx` band spaces the groups. The colour legend already names the series, so hide the repeated inner axis with `"x": { "axis": false }`.

Which channel you pick decides what you get. The one on the mark's own domain axis groups — `fx` for `bar_y`, `fy` for `bar_x` — while the other splits the chart into small multiples, where each subplot is a whole bar chart. A `bar_y` split by `fy` is a stack of rows and follows the rules [below](#stacking-trends-into-rows); a `bar_x` split by `fx` keeps its inner axis per column. Setting both gives a grid of one per (`fx` × `fy`) pair. Every scale but the facet band stays shared, so the subplots are comparable however you slice them; past a handful of facets even a grouped chart reads as small multiples, since each group gets that much less width. Facet channels are accepted on bars, lines and areas.

```json
{
  "@block/plot": {
    "bar_y": {
      "from": { "@expr/query": "SELECT region, service, requests FROM traffic" },
      "fx": "region",
      "x": "service",
      "y": "requests",
      "color": "service",
      "scales": { "x": { "axis": false }, "fx": { "label": "Region" } }
    }
  }
}
```

### Stacking trends into rows

`fy` on a `line_y`, `area_y`, or `bar_y` creates one chart row per facet value, with each row labelled by that value. Rows share the y scale. The y axis is hidden by default; set `"y": { "axis": true }` to show it. Rows have no gap by default; set `"fy": { "gap": 0.1 }` to add one. Without `row_height`, the chart divides its height among the rows. Set `"fy": { "row_height": "12r" }` to give each row a fixed height. Crosshairs and `changes` markers are shown in the row for their series. Annotations without an `fy` channel span all rows; annotations with an `fy` value appear in the matching row.

```json
{
  "@block/plot": {
    "line_y": {
      "from": {
        "@expr/timeseries_query": {
          "from": "spans",
          "select": "count()",
          "group_by": "ServiceName"
        }
      },
      "y": "count()",
      "fy": "ServiceName",
      "changes": true,
      "scales": { "fy": { "row_height": "12r" } }
    }
  }
}
```

Several marks sharing one set of axes via `multi`:

```json
{
  "@block/plot": {
    "multi": {
      "from": { "@expr/query": "SELECT _ts, p50, p95 FROM latency" },
      "marks": [
        { "line_y": { "y": "p50", "label": "p50" } },
        { "line_y": { "y": "p95", "label": "p95" } }
      ]
    }
  }
}
```

A value channel takes a **list** instead of one column (`"y": ["p50", "p95"]`), folding it into one series per entry without restating the mark; `label` names them in order.

Channels, a mark's `where`, and `label` take an [expression](../expressions/index.md), so a chart can follow a control instead of being duplicated behind a [`@block/case`](layout-and-containers.md). Scale `format`, `label`, and `domain` fields also accept expressions. The `zero` field on the `x` and `y` scales accepts an expression, which lets a template enable a zero baseline for measures that represent amounts. Expressions apply to the whole field, including list-valued fields, so one chart can change _how many_ series it draws and their labels:

```json
{
  "line_y": {
    "from": {
      "@expr/timeseries_query": {
        "from": "metrics_sum",
        "select": {
          "@expr/case": {
            "lookup": {
              "from": { "@expr/get": "mode" },
              "cases": { "split": ["RxRate", "TxRate"] },
              "default": ["TotalRate"]
            }
          }
        }
      }
    },
    "y": {
      "@expr/case": {
        "lookup": {
          "from": { "@expr/get": "mode" },
          "cases": { "split": ["RxRate", "TxRate"] },
          "default": "TotalRate"
        }
      }
    },
    "label": {
      "@expr/case": {
        "lookup": {
          "from": { "@expr/get": "mode" },
          "cases": { "split": ["in", "out"] },
          "default": []
        }
      }
    }
  }
}
```

The same holds for the column-naming fields on `@block/treemap`, `@block/arc`, `@block/graph`, `@block/waffle` and `@block/waterfall` — a hierarchy or map can follow the same control as the chart beside it.

A channel is the `SELECT` item, so it must resolve before the query compiles — an expression there is read once per change rather than per row, and one that yields a table is rejected. Keep the `select` and the channel on the same choice, or alias the column once (`"select": [{ "Value": { "@expr/case": … } }], "y": "Value"`) and let the channel stay fixed.

A `cell` grid coloured by a value is a heatmap. For the two common calendar shapes there's a **`calendar`** mark that expands to a `cell` with the right defaults, so you supply only `from`, `x`, `y`, and `color`:

- `"interval": "week"` — a GitHub-style contribution calendar: week columns (`x`) × weekday rows (`y`), one cell per day. It hides the week axis and labels the weekday rows.
- `"interval": "day"` — a punch card: weekday columns (`x`) × hour-of-day rows (`y`), one cell per hour. It labels the weekday columns.

Both marks derive discrete colour swatches from the data with a `quantile` scale and fill their container by default. Set `aspect_ratio: 1` to make the cells square. If the x axis has one band, set `content_width` to a column count such as `"40c"`; the plot uses that width and fills its height. `cell_gap` sets the pixel gap between cells on both axes. Override scale defaults through `scales`. The weekday axis expects an ISO day-of-week number (1 = Monday through 7 = Sunday) and displays the localized day name.

```json
{
  "@block/plot": {
    "calendar": {
      "from": { "@expr/query": "SELECT week, dow, commits FROM contributions" },
      "x": "week",
      "y": "dow",
      "color": "commits",
      "interval": "week"
    }
  }
}
```

A `calendar` is a `cell`; reach for `cell` directly when you need a heatmap that isn't a calendar (e.g. a latency × time grid). The options the `calendar` sets are all plain `cell` options: `aspect_ratio: 1` squares the cells (the chart then derives its height from its width), `border_radius` rounds their corners, and a binned `color` scale gives the discrete swatches. A colour scale bins a measure three ways: `"type": "quantile"` (`n` equal-count buckets, the calendar default) and `"type": "quantize"` (`n` equal-width buckets) both derive their breakpoints from the data — like a continuous scale reading its extent — while `"type": "threshold"` takes explicit boundaries in `domain`.

### Gaps in a timeseries

A timeseries query returns rows only for the buckets it found data in, but the chart draws the whole grid: every bucket of the window the query ran over, at the width it bucketed by. What a mark shows in a bucket no row covers depends on its shape. A bar or an area reads it as `0`, since nothing counted is zero. A line and a heatmap cell leave it empty, so the line breaks there and the cell stays blank. A mark split into series by `color`, `z`, or a facet fills each series' own empty buckets, so a series with no rows in a bucket leaves the others where they are — including a bar grouped by `fx` over the bucket, whose empty groups keep their band.

Only a bucket the query returned nothing for is filled. A row it returned holding NULL is a reading it took and had no value for, which stays NULL and draws as a break.

Set **`fill`** on the mark to override what an empty bucket shows, with `0` or `null`: `"fill": null` on a bar leaves the empty buckets undrawn, and `"fill": 0` on a line closes the break. It takes an [expression](../expressions/index.md), so one control can switch it. On a `multi` it sits in the shared data block and applies to every mark. Set it to `null` for a gauge or a level — a queue depth, a memory reading — where a bucket with no sample was not measured at zero. `@block/stat`'s `series` takes the same `fill` for its sparkline.

```json
{
  "@block/plot": {
    "bar_y": {
      "from": { "@expr/timeseries_query": { "from": "requests", "select": "count()" } },
      "y": "count()",
      "fill": null
    }
  }
}
```

Only a bucketed source has a grid to complete. A chart over a plain query or an inline table draws exactly the rows it was given. The grid rides on the result's own time context, so it survives being kept in a [`@block/context`](composition-and-reuse.md#blockcontext) key, read by several marks, and shaped along the way — a mark's `where` or `limit` narrows the rows that came back without narrowing the window the chart draws, so the buckets it removed are drawn as empty. Set `fill` on such a mark when that reads wrong. (A `cell` heatmap is the exception that fills without a time axis: its grid is every `x` × `y` pair its own rows carry, so a blank cell renders blank rather than at the bottom of the colour scale.)

The rows a query returns are never filled either, so a [`@block/table`](#blocktable) over the same query lists what came back; use [`@expr/densify`](../expressions/transforms.md#exprdensify) when you need those rows dense. A query that returns nothing renders the [empty state](#empty-states) rather than a grid of zeroes.

### Change annotations

Set **`changes`** on a series mark (`line_y`, `area_y`, `bar_y`) — the marks that carry a series the detector can scan — and the chart adds one [external annotation](#external-annotations) that reads from an `@expr/query` wrapping [`@expr/changes`](../expressions/transforms.md#exprchanges). The wrapped query runs the detector over the mark's own data (value = mark's `y`, axis = mark's `x` or the source's time axis, series = the mark's `color` / `z` column) and filters to actual change rows. The annotation renders each change as a vertical rule coloured by severity through the `annotation_severity` palette, with the change kind in the crosshair tooltip. `true` runs the detector at its defaults; an object passes its knobs through (`kinds`, `min_magnitude`, `max_changes`, `min_segment_size`, `seasonality`). Authored per mark — not on a `multi` (it would cascade indiscriminately) and not on a non-series mark. Change annotations stay out of the colour scale and the legend — they mark severity, not a series.

```json
{
  "@block/plot": {
    "line_y": {
      "from": {
        "@expr/timeseries_query": {
          "from": "requests",
          "select": { "as": { "ErrorCount": "countIf(StatusCode >= 400)" } }
        }
      },
      "y": "ErrorCount",
      "changes": { "min_magnitude": 1 }
    }
  }
}
```

### External annotations

Set **`annotations`** at the whole-plot position — on the single mark or on a `multi` — to draw external overlays atop the plot's coordinate system. Each entry runs its own query (or none, when every channel is a constant) and produces one drawn annotation per row. There are three variants:

- **`point`** — a vertical rule at each row's `x`, with an optional `line` style (`{ literal: 'solid' | 'dashed' | 'dotted' }`; a bare column name reads a per-row style).
- **`range`** — a tinted rect between each row's `x1` and `x2`, spanning the plot's height. `fill_opacity` defaults to `0.07`.
- **`threshold`** — a horizontal rule at each y an `at` comparator names. The comparator is the same shape a workflow threshold detector uses: `{ above: y }`, `{ below: y }`, `{ between: [y1, y2] }`, or `{ outside: [y1, y2] }`. `breach_opacity` (default `0`, off) tints the breach region on top. `at`, or an operand inside it, can be an [expression](../expressions/index.md), so the threshold can come from a query; a comparator or operand that resolves to null draws nothing.

The `color` slot admits either a raw channel spec (a `{ literal }` constant, or a column of CSS colour strings for per-row colouring) or the palette shorthand `{ severity: … }` — the inner value is an `ExpressibleChannelSpec` that resolves through the `annotation_severity` chart palette: `{ literal: 'critical' }` pins one severity, and a bare column name (`{ severity: 'severity' }`) maps each row's severity through the palette. `label` and `detail` are expressible strings for a caption near the mark and the hover-card body. Annotations piggyback on the plot's own scales — they contribute nothing to scale inference or to the legend. Calendar plots do not accept annotations (no continuous time axis to overlay).

```json
{
  "@block/plot": {
    "line_y": {
      "from": {
        "@expr/timeseries_query": {
          "from": "requests",
          "select": { "as": { "P95": "quantile(0.95)(DurationMs)" } }
        }
      },
      "y": "P95",
      "annotations": [
        {
          "range": {
            "from": "incidents",
            "x1": "started_at",
            "x2": "resolved_at",
            "color": { "severity": "critical" },
            "fill_opacity": 0.08
          }
        },
        {
          "threshold": {
            "at": { "above": 500 },
            "color": { "severity": "warning" },
            "label": "SLO 500 ms"
          }
        },
        {
          "point": {
            "from": "deploys",
            "x": "deployed_at",
            "line": "dotted",
            "color": { "severity": "neutral" }
          }
        }
      ]
    }
  }
}
```

### Reading a chart on hover

Hovering a heatmap reads out the whole hovered column — one row per band with its value, swatched in that cell's colour and with the band under the pointer emphasized — so a latency × time grid shows the distribution at that instant rather than just the one cell. The measure is colour-encoded, so it has no axis to carry its format: the readout takes the [format the coloured column declares](../../frames/views.md#scalars-name-your-data-once), and `scales.color`'s own **`format`** (`"percent"`, `"duration"`, …) overrides it.

Hovering a horizontal bar (`bar_x`) reads out **the whole band**: the category as the header, one row per stack segment — swatched in the segment's own colour, with the one under the pointer emphasized — and the band's total in the footer. Anywhere in a band's row hits it, including outside the drawn bar, so a tail bar a couple of pixels long is still readable. Values go through the **value axis's** own `format` and the category through the band axis's, exactly as their ticks read; a bar with no `color` column — or one coloured by its own band, where the category would only repeat the header — labels its single row after the value axis (`scales.x.label`, else the column). That label [takes an expression](../../frames/views.md#scalars-name-your-data-once), so a chart whose measure is picked at runtime names it in the readout rather than falling back to whatever the column happens to be called. Faceted charts read out per subplot, and this works on a **`compact`** chart — one that draws no axes at all — which is the case that needs it most.

There is no separate switch for it: it rides `@block/crosshair`'s **`enabled`**, the one setting for "charts answer the pointer", so `"enabled": false` turns both off. Outside a crosshair scope the bar readout is still on — it is per-chart, with no shared cursor to sync — and `top_n` caps its segment rows the same way it caps the crosshair's series rows.

### Brushing a distribution

A drag across a chart commits **every axis that declares a brush**: a time axis sets the page's time range, and an axis with `"brush": { "filter": { "field": … } }` adds a range predicate to the surrounding [`FilterContext`](inputs-and-controls.md) — one live filter per axis, replaced by the next drag and removable as a pill in the filter bar. So on a latency heatmap, dragging a box picks both the window and the latency band to look at.

`field` names the **view column** to filter, which is rarely the column the axis plots: a heatmap's y is usually a query-local bucket (`roundDown(DurationMs, …)`) that no view scalar binds, so the predicate targets `DurationMs` instead. Give the axis an explicit numeric `domain` and its bands are read as bucket lower bounds — selecting the 100ms and 300ms bands filters `DurationMs >= 100 AND DurationMs < 1000`, and the top band is open-ended. Without one the bands are plain values and the range is closed at both ends. Non-numeric bands can't express a range, so they commit nothing.

Add **`tables`** whenever `field` isn't a column on every table in the view. An unscoped filter goes into each table's `WHERE`, so a traces-only `DurationMs` against a view that also carries `logs` fails to compile — and against a deliberately unscoped table (`disable_auto_scope`) it silently narrows data the panel should receive unfiltered.

```json
{
  "@block/plot": {
    "cell": {
      "from": {
        "@expr/timeseries_query": {
          "from": "traces",
          "select": [
            {
              "as": {
                "Bucket": "roundDown(DurationMs, [0, 10, 100, 1000, 10000])",
                "RequestCount": "count()"
              }
            }
          ],
          "group_by": "Bucket"
        }
      },
      "y": "Bucket",
      "color": "RequestCount",
      "scales": {
        "y": {
          "domain": [0, 10, 100, 1000, 10000],
          "reverse": true,
          "format": "duration",
          "brush": { "filter": { "field": "DurationMs", "tables": ["traces"] } }
        }
      }
    }
  }
}
```

### Consistent colours across charts

By default each chart colours its categories independently, so the same value can land on different colours in two charts side by side. To pin a value to one colour across a frame, give the charts a shared **`share`** key on their colour scale. Every chart naming the same key pools the distinct values it colours by; each value is assigned a colour by its rank in the sorted **union** of them all — so a chart that only sees some of the values still colours the ones it has consistently with its siblings. It's opt-in: charts without a `share` key keep colouring independently. `share` pins nothing itself, so it cannot be combined with an explicit `range`, `domain`, `scheme`, or `{ palette }` — those pin the chart's colours outright, which leaves the pooled assignment nowhere to land, so the pair is rejected rather than one silently winning. Sharing applies to categorical colours only; a chart colouring by a numeric measure keeps its continuous ramp. `share` sits under `scales.color` on every chart that has a colour scale — `@block/plot`, `@block/arc`, `@block/treemap`, `@block/waffle`, and `@block/waterfall`:

```json
{
  "@block/grid": {
    "cols": 2,
    "items": [
      {
        "@block/plot": {
          "bar_y": {
            "from": { "@expr/query": "SELECT _ts, cost, model FROM usage" },
            "y": "cost",
            "color": "model",
            "scales": { "color": { "share": "model" } }
          }
        }
      },
      {
        "@block/arc": {
          "donut": {
            "from": { "@expr/query": "SELECT model, cost FROM usage" },
            "group": "model",
            "value": "cost",
            "scales": { "color": { "share": "model" } }
          }
        }
      }
    ]
  }
}
```

Sharing is frame-scoped: a key pools charts within one frame rather than across frames.

### Semantic palettes

When a colour channel carries a field with fixed, meaningful values — log severity, span outcome, HTTP status class — name a **palette** as the range instead of listing colours: `"range": { "palette": "severity" }`. Entries are matched to the `domain` by name (not position) and resolve to design-system tokens, so the colours follow the theme in light and dark. Omit `domain` to take the palette's own entry order; author one only to restrict or reorder the series. The available palettes are `severity`, `outcome`, `signal`, `http_status`, `cache`, `annotation_severity` (`critical`, `warning`, `ok`, `info`, `neutral`), and `profile_frame_type` (the OTel `profile.frame.type` values and `unsymbolized`).

When the field uses its own names for some entries, map them with `aliases` instead of renaming the values in SQL. Each alias is a data value, and its target is the palette entry whose colour it takes:

```json
{
  "range": { "palette": "annotation_severity", "aliases": { "resolved": "ok", "stale": "neutral" } }
}
```

The legend, tooltips, and legend filters show the data values (`resolved`, `stale`). Without a `domain`, the scale takes the palette's entry order with each aliased entry replaced by its aliases: `critical`, `warning`, `resolved`, `info`, `stale`. An alias can't be one of the palette's own entry names, and its target must be an entry of the palette.

A palette matches its domain **exactly** — a value that is neither an entry nor an alias is an authoring error. Normalize other field values in SQL to palette entry names rather than passing them through. Palettes work on `scales.color` for every chart family: `@block/plot`, `@block/arc`, `@block/treemap`, `@block/waffle`, `@block/waterfall`, and `@block/flamegraph`.

### Stacking order

The stacking marks — `area_y`, `bar_y`, `bar_x` — lay their series out in the colour scale's `domain` order, first entry at the baseline, so a stack reads the way its legend does. With no `domain` the order is the values' own, which is what the legend shows anyway. Authoring one (or taking a `{ palette }`'s entry order) sets both: a `severity` palette stacks `fatal` at the baseline and `unspecified` on top rather than alphabetically. A value the `domain` omits stacks after every value it lists.

## `@block/table`

When the rows _are_ the answer — a list of services, the slowest traces, recent errors — show a table. Point `from` at a query and you get a table for free; the interesting part is configuring it:

- **Columns.** Omit `columns` to show whatever the query returns, or list them to control order, headings, and formatting. A column can display a value (`{ "title": ..., "value": ... }`), a formatted value (add a `format` like `"duration"`, `"bytes"`, `"percent"`), or a Handlebars `template` that composes several fields into one cell. `value` is a SQL value expression: when the result has a column by that name it reads that column, and anything else (`"Bytes / 1024"`, `"concat(Host, ':', Port)"`) is computed by the database as part of the table's query, so it sorts and filters like any other column. A computed column is keyed by its `id`, which defaults to the expression text; set one to give it a readable name. A column's `title` takes an [expression](../expressions/index.md), so a heading can name whichever measure a control selected rather than being fixed. A `title` can also be a `@block/text`, which renders as the header. A column's `description` adds an info icon after the header with the description in its tooltip, like a panel's `description`. An optional `column` names the data column behind the cell — the header sorts by it and the cell's filter menu targets it (it defaults to the column `value` displays; on a template or block column it is the only way to make the header interactive).
- **Displayed columns.** Every table lets the user hide, show and reorder columns: each header has a hover menu and can be dragged, and a columns button opens the columns menu and shows how many are hidden. The button sits in the panel header next to the title, or at the right end of the table's header row when the table has no panel header. The state lives in `displayed_columns`, an ordered list of column keys (a column's `id`, which defaults to its `value`). Omit it and the choice lasts for the page; bind it to [`@expr/local_state`](../expressions/state-and-context.md) (`"displayed_columns": { "@expr/local_state": { "key": "services_columns", "schema": { "type": "array", "items": { "type": "string" } } } }`) to keep it on the user's machine; set a literal list (`"displayed_columns": ["ServiceName", "Latency"]`) to pin the columns with no controls. Keys naming no column are ignored, and an empty selection shows every column.
- **Cell subtitles.** A value column may carry a `subtitle` — a second per-row line rendered beneath the value in a smaller text style with the muted foreground color. It takes the same SQL shape as `value`: a column name reads another row column (`"subtitle": "Owner"`), any other expression is computed in the query (`"subtitle": "concat(Owner, ' • ', Region)"`). Set on any column, it bumps `row_height` (see below) to `"1.5"` under the default `"auto"`, so cells have room for both lines. A row whose subtitle is empty or null renders only the value, vertically centered in the cell.
- **Cell background color.** A value column may carry a `background_color` — a semantic tone (`default`, `muted`, `info`, `success`, `warning`, `error`, `inverted`) that tints the whole cell with the same surface as a container's `background_color`, including its text color. Resolved per row with the row's fields in scope, so an `@expr/case` yields conditional row tinting (`"background_color": { "@expr/case": {"lookup": {"from": {"@expr/get": "severity"}, "cases": {"high": "error", "medium": "warning", "low": "success"}, "default": "default"}} }`); a literal tone applies the same fill to every row. `default` leaves the cell untinted.
- **Row background color.** The block itself takes a `background_color`: a SQL expression whose per-row value is a tone name, spliced into `from` as an aliased select item so the database (or the in-memory planner) computes the tone alongside the row data. The tone applies to every cell in the row unless a column's own `background_color` overrides it. A row whose value does not name a tone renders no tint and warns to the console once per unrecognised value. Example: `"background_color": "multiIf(Outcome = 'Ok', 'success', Outcome = 'Error', 'error', 'default')"`.
- **Row height.** `row_height` scales body and header rows by a line-height ratio: `"1"` for the single-line default, `"1.5"` when cells need room for a `subtitle` beneath the value. `"auto"` (the default) picks `"1.5"` when any column has a `subtitle`, else `"1"`. Set explicitly to force a ratio regardless of what the columns declare — `"1.5"` widens the rows without a subtitle; `"1"` drops any authored `subtitle` from the cell, since the single-line layout has no room to render it.
- **Row trigger.** `row_trigger` sets what activating a table row does. Waffle cells use `cell_trigger` and waffle group labels `group_trigger`; timeline events use `event_trigger`, and timeline captions use `labels.trigger`. Choose `click` to open a triggerable, `link` to navigate, or `peek` to support both. Rows are not interactive without a trigger.
- **Drill-in.** `{ "click": … }` takes a triggerable and opens a detail view for the activated row. A `@block/drawer` opens with the row's columns in context. An expression runs once with those columns in scope; the row remains interactive while it runs. Activating another row replaces the current activation and aborts its command run. Commands settle at their outcome, and queries settle at their first result. Failed expressions appear in a toast. `@block/button.click` and `@block/checkbox.change` accept the same triggerable forms.
- **Publishing rows.** A `row_trigger` drawer receives the clicked row's columns as context values. Set `as` to also publish rows as tables that nested blocks can bind by name. For example, `"as": { "selected": "row" }` publishes the clicked row as a single-row table under `row`; `"visible"` publishes the current page, and `"all"` publishes the full result set. Read a field with `@expr/get` (for example, `"row.Duration"`) or pass the table to a table-shaped block such as `@block/kv` with `from: "selected"`. A bare string publishes the selected row (`"as": "row"`); a list publishes each output under its own name (`"as": ["visible", "selected"]`). Inside the drawer, read clicked-row fields by name, such as `"@expr/get": "Duration"`. Closing the drawer clears the `selected` table before the drawer body is removed. A drawer query that reads a parameter from `selected` can then receive an undefined value and fail.
- **Column widths.** Each text column is sized from its header or the 90th-percentile length of its values and subtitles, whichever is longer. The calculated width ranges from 6 to 48 characters. Text columns reach their calculated width plus cell padding before sharing the remaining row space in proportion to their calculated widths. Values and header labels that exceed their column width stay on one line and end in an ellipsis. Hover a header to see its full label. Block columns use their content width. The table scrolls horizontally when the minimum widths do not fit.
- **Row links.** `{ "link": … }` makes the whole row a link. Frame and URL targets render as native links that support copying the address, opening in a new tab, and keyboard focus. File and entry targets link to `/workspace` with the file in the query. A plain click opens the file in the editor panel beside the current page; modified and middle clicks open a new tab at the home page with the file open in the editor. Row links accept the same target arms as [`@block/link`](content-and-media.md#blocklink) (`frame`, `frame_id`, `to`, `file`, `ref`), with a per-row `label` inside the arm and no `variant`. Each arm accepts a bare string shorthand. The target and `label` are evaluated per row with that row's fields in scope. Use `@expr/case` for a conditional target. The label is the link's accessible name and is not shown. Frame validation checks literal row link targets. A cell can still hold its own `@block/link` in a block column and remains clickable above the row link.
- **Peek.** `{ "peek": { "click": …, "link": … } }` makes the row a real link and gives it a triggerable. A click or Enter without a modifier key opens the triggerable. Modified clicks or Enter, middle clicks, and the context menu follow the link. The triggerable receives the row's fields; the link target adds no fields to the triggerable's context. If the link target resolves empty, the row has no anchor and a click opens the triggerable.
- **Choosing the arm from a parameter.** `row_trigger` accepts an expression that resolves to one arm, so a template can pick the arm with `@expr/case` over a parameter. The expression is resolved once for the block, in the block's context, and cannot read row fields. The chosen arm's link target and triggerable are still evaluated per row. A relative frame id inside an expression-chosen arm is not resolved against the authoring file; write the full frame id there.
- **Overflow.** Every table either paginates or scrolls. The default is pagination; set `overflow` to `{ "scroll": {} }` to keep all rows in a scroll area instead (with `content_height: "auto"` the area has no height cap, so the table lists every row and the page scrolls), or to `{ "pagination": { "page_size": 25 } }` (the `page_size` is bindable to a control) to size the pages. A page past the end of the result returns to the first page, or to the last page when the table has a total. Prefer a page size from **1, 5, 10, 25, 50, 100** — familiar steps keep tables consistent across pages.
- **Content height.** `content_height` is `"fixed"` by default — the body reserves a full page's height so a short last page keeps the same footprint (no jump when paging). Set `"auto"` to size the body to its content instead; in scroll mode this also removes the body's height cap. The panel's own `height` sizes the card around it. In a [notebook](../notebooks.md) cell the body always sizes to its content: the result sits in the document's flow, where reserved blank space is a hole rather than a stable slot.
- **Deferred columns.** Use `defer` for columns that cost more to compute than the rows, such as an aggregate over a large fact table or a join from another signal. Keep `from` to the query that defines the rows (identity, sort key, count), then add a named `defer` entry for each expensive set of columns. Each entry has a Table-valued `from` and an `on` join key; a string joins same-named columns, and a record maps `{ "table column": "defer column" }`. Rows render immediately with shimmer placeholders in deferred cells. Each entry loads in the background and left-joins when ready. The entry can read the table's `visible` rows and limit its query to the displayed page (`"where": "Sid IN (SELECT Sid FROM visible)"`), or load the whole window once so page flips use the loaded result. An entry that reads `visible` shows placeholders after a page, sort, or filter change until its result for the new rows arrives. Deferred columns cannot be sorted or filtered by cell because sorting and table-local filters are composed into `from`, which cannot use deferred columns.
- **Spark cells.** Wrap a defer entry's timeseries in [`@expr/nest`](../expressions/transforms.md#exprnest) to render a compact chart for each row. Set `content_width` to a column count, such as `"35c"`, to size the chart. A bucketed series uses the aligned time column for its x axis.

A rows-first table whose usage columns fill in from a second query:

```json
{
  "@block/table": {
    "from": {
      "@expr/query": {
        "from": "logs",
        "select": [{ "as": { "Sid": "SessionId", "LastActive": "maxOrNull(Timestamp)" } }],
        "group_by": "Sid",
        "order_by": { "by": { "LastActive": "desc" } }
      }
    },
    "defer": {
      "usage": {
        "from": {
          "@expr/query": {
            "from": "metrics_sum",
            "select": ["SessionId", "Cost", "Tokens"],
            "group_by": "SessionId"
          }
        },
        "on": { "Sid": "SessionId" }
      }
    },
    "columns": [
      { "title": "Last active", "value": "LastActive", "format": "relative" },
      { "title": "Cost", "value": "Cost", "format": { "currency": "USD" } }
    ]
  }
}
```

A query-shaped table with formatted columns and row drill-in:

```json
{
  "@block/table": {
    "from": { "@expr/query": "SELECT SpanName, Duration, StatusCode FROM traces" },
    "columns": [
      { "title": "Span", "value": "SpanName" },
      { "title": "Duration", "value": "Duration", "format": "duration" }
    ],
    "row_trigger": { "click": { "@block/drawer": { "title": "Span detail", "@block/text": "…" } } }
  }
}
```

Make each row a link to that row's frame instead of a drawer:

```json
{
  "@block/table": {
    "from": { "@expr/query": "SELECT ServiceName, region FROM services" },
    "row_trigger": {
      "link": {
        "route": {
          "route": "services/{ServiceName}",
          "params": { "ServiceName": { "@expr/get_context": "ServiceName" } },
          "label": { "@expr/handlebars": "View {{ServiceName}}" }
        }
      }
    }
  }
}
```

Open a drawer on a plain click and keep the row a link to the service page:

```json
{
  "@block/table": {
    "from": { "@expr/query": "SELECT ServiceName, region FROM services" },
    "row_trigger": {
      "peek": {
        "click": {
          "@block/drawer": { "title": { "@expr/get_context": "ServiceName" }, "@block/text": "…" }
        },
        "link": { "route": "services/{ServiceName}" }
      }
    }
  }
}
```

Let a template parameter choose between the drawer and the link. `mode` is a parameter of the template that contains the table:

```json
{
  "@block/table": {
    "from": { "@expr/query": "SELECT ServiceName, region FROM services" },
    "row_trigger": {
      "@expr/case": {
        "lookup": {
          "from": { "@expr/get": "mode" },
          "cases": {
            "drawer": {
              "click": {
                "@block/drawer": {
                  "title": { "@expr/get_context": "ServiceName" },
                  "@block/text": "…"
                }
              }
            }
          },
          "default": { "link": { "route": "@opentelemetry/services/{ServiceName}" } }
        }
      }
    }
  }
}
```

Switch from paging to a scroll area:

```json
{
  "@block/table": {
    "from": { "@expr/query": "SELECT service, region FROM services" },
    "overflow": { "scroll": {} }
  }
}
```

## `@block/arc`

Part-of-whole as wedges: one slice per `group`, sized by summed `value`. Reach for it to show composition — traffic by service, cost by team. The shape is an external variant, the way `@block/plot` tags its marks: **`pie`** (a full circle), **`donut`** (a centered hole, `inner_radius` defaulting to `0.6`), or **`sunburst`** (an array `group`, nesting one ring per level for a hierarchy).

```json
{
  "@block/arc": {
    "donut": {
      "from": { "@expr/query": "SELECT service, count FROM requests" },
      "group": "service",
      "value": "count",
      "inner_radius": 0.5
    }
  }
}
```

## `@block/treemap`

Part-of-whole as nested rectangles, sized by `value`. Prefer it over an arc when the breakdown is hierarchical or has many categories — a treemap packs far more groups legibly than a pie.

```json
{
  "@block/treemap": {
    "from": { "@expr/query": "SELECT region, service, count FROM requests" },
    "group": ["region", "service"],
    "value": "count"
  }
}
```

## `@block/waffle`

An infrastructure waffle map: one colored cell per **entity** (pod, host, container, CPU core), optionally partitioned into labeled sections by `group` — the host-map chart shape, in `hex` (default) or `square` cells. Groups form squarish multi-row clusters, contiguous by default (`cell_gap: 0`), on an outline-only background lattice; identity lives in the hover tooltip rather than inline labels.

`from` must produce one row per entity (duplicates throw). `color` drives the cell fill — numeric through a ramp, categorical through swatches, or by `group` when omitted — and the cell's outline derives from it. `fill` takes a `0–1` share that fills the cell in its own color, from the bottom by default; `{ "expression": "mem_share", "origin": "center" }` grows it from the centre instead, as an area-true shape. `cell_gap` spaces the cells. A metric with absolute meaning (CPU share, disk fullness) calls for a `threshold` scale with authored breakpoints — threshold bins get a labeled legend. Set `"legend": false` to hide the legend above the map. Cells sort hottest-first within each section, and `limit` (default 500) caps the map proportionally across groups, with a "Showing N of M" footer.

`label` selects the display name in the tooltip header and link label. It defaults to `entity`, which remains the cell identity. Long headers wrap and truncate after two lines. The tooltip rows for `color` and `fill` use each column's view scalar title. A column without a view scalar title uses its column name.

Interactivity: hovering shows the entity's values, and categorical legend entries toggle filter pills on the view tables that have the `color` column. `cell_trigger` sets what activating a cell does, with the same three arms as a [table row trigger](#blocktable): `link` makes every cell a real anchor to its entity page (the target resolves against the cell's row), `click` opens a triggerable with the row's fields in scope, and `peek` does both. `group_trigger` does the same for group labels, resolved against the group's first cell row: a `link` renders the label as a text link, and a label whose link target is empty stays plain text. Group labels show their full name on hover.

```json
{
  "@block/waffle": {
    "from": {
      "@expr/query": "SELECT K8sPodName, K8sNamespaceName, avg(Value) AS CpuCores FROM metrics_gauge WHERE MetricName = 'k8s.pod.cpu.usage' GROUP BY K8sPodName, K8sNamespaceName"
    },
    "entity": "K8sPodName",
    "group": "K8sNamespaceName",
    "color": "CpuCores",
    "scales": { "color": { "type": "threshold", "domain": [0.5, 1, 2], "scheme": "oranges" } },
    "cell_trigger": {
      "link": {
        "route": {
          "route": "@opentelemetry/k8s/{K8sNamespaceName}/{K8sPodName}",
          "params": {
            "K8sNamespaceName": { "@expr/get": "K8sNamespaceName" },
            "K8sPodName": { "@expr/get": "K8sPodName" }
          }
        }
      }
    }
  }
}
```

## `@block/graph`

Relationships between entities. Map `source` / `target` columns to edges; their unique values become vertices in a service dependency map or call graph. Use `layout` to choose the algorithm and direction. Set `chip_size` (`xs`, `sm`, `md` or `lg`, default `lg`) to size node cards; `xs` suits graphs with many services. A `weight` column scales edge stroke width by the square root of its value, normalised across rendered edges. To make vertices interactive, add a `nodes` table with `{ from, id }`, one row per vertex, and a `click` triggerable. Clicking a vertex with a metadata row activates the triggerable with that row's fields in context. Vertices without a metadata row are not clickable. `nodes.icon` names a column containing a per-vertex icon, such as a Lucide name or a `telemetry.sdk.language` value. An empty or unknown icon name uses the default glyph. `nodes.color` names a column containing a `BackgroundColor` tone (`default`, `muted`, `inverted`, `error`, `warning`, `success`, or `info`). The tone colors the vertex's stripe and glyph. A missing or unrecognized tone uses the neutral style.

`nodes.group` names the column containing each vertex's group label. With `layered`, vertices that share a non-empty label appear inside a box captioned with that label. Vertices with an empty label or no metadata row remain outside the boxes. `tree` and `force` ignore `nodes.group`. Set `nodes.group` to `{ "by": "<column>", "click": <triggerable> }` to make each caption clickable. The triggerable receives the first vertex's metadata row in context. Read fields that have one value across the group, such as the `by` column.

```json
{
  "@block/graph": {
    "from": { "@expr/query": "SELECT src_service, dst_service, calls FROM dependencies" },
    "source": "src_service",
    "target": "dst_service",
    "weight": "calls",
    "nodes": {
      "from": { "@expr/query": "SELECT ServiceName, Icon, AlertTone, Namespace FROM services" },
      "id": "ServiceName",
      "icon": "Icon",
      "color": "AlertTone",
      "group": {
        "by": "Namespace",
        "click": {
          "@block/drawer": { "title": { "@expr/handlebars": "{{Namespace}}" }, "@block/text": "…" }
        }
      },
      "click": {
        "@block/drawer": { "title": { "@expr/handlebars": "{{ServiceName}}" }, "@block/text": "…" }
      }
    },
    "layout": { "algorithm": "layered", "direction": "DOWN" }
  }
}
```

## `@block/waterfall`

The trace view: span events laid out over time and nested by parent. Map start/end timestamps, a span id, and a label; add `parent_id` to build the call tree. A `click` triggerable makes every span activatable — clicking a span's label or bar opens it with that span's fields in context, the same contract as a table row click; `as` additionally publishes the clicked span as a single-row table (`selected`) that a `@block/kv` can render whole.

The **`subtitle`** channel adds a smaller, muted line under the label, such as the span's service, peer, or route. When `subtitle` is authored, every row reserves space for the second line, including rows whose column value is empty. Both lines truncate to the label column's width. Hover the row to read the full label and subtitle alongside the span's timings. The panel's `description` prop supplies tooltip text next to the title, as on other visualization blocks.

The **`color`** channel drives the bar's fill through `scales.color`: categorical values can distinguish services, a numeric column uses a ramp, and `{ "palette": "outcome" }` suits span status. The scale also accepts `share` to use the same colours as a sibling chart.

```json
{
  "@block/waterfall": {
    "from": {
      "@expr/query": {
        "from": "traces",
        "select": {
          "as": {
            "start": "Timestamp",
            "end": "Timestamp + Duration",
            "spanId": "SpanId",
            "spanName": "SpanName",
            "serviceName": "ServiceName",
            "parentSpanId": "ParentSpanId"
          }
        }
      }
    },
    "x1": "start",
    "x2": "end",
    "y": "spanId",
    "label": "spanName",
    "subtitle": "serviceName",
    "color": "serviceName",
    "scales": { "color": { "share": "service" } },
    "parent_id": "parentSpanId",
    "as": "selected",
    "click": {
      "@block/drawer": {
        "title": { "@expr/handlebars": "{{spanName}}" },
        "@block/kv": { "from": "selected", "columns": [{ "value": "spanName" }] }
      }
    }
  }
}
```

## `@block/flamegraph`

A profile appears as a call tree. Each frame is a bar sized by its share of the total, with callees below it (`icicle`, the default) or above it (`"orientation": "flame"`). Provide **one row per folded node**: `node_id` identifies the node, `parent_id` identifies its caller (`null` for a root), `label` is the frame text, and `value` is its total. When the result has several roots, the block places them under a synthetic `all` root.

- **Fold and trim in the query.** Fold stacks into nodes in SQL, then keep nodes whose `value` is at least a fraction of the total, such as 0.1%. Because each node's value is at least the sum of its callees' values, this threshold removes whole subtrees. Do not trim with `LIMIT`: a retained node whose parent row was removed causes the block to fail. An untrimmed day of one service's CPU samples can fold to millions of nodes; at 0.1% it folds to a few thousand.
- **`limit`** is the most nodes the block draws, 500,000 by default. The block fails with an error when the query returns more, instead of drawing a tree that a cut removed callers from. Raise it only when a profile needs it: above the default, loading blocks the page for about a second per million nodes. The block asks the database for one row more than the limit: over a view table the `LIMIT` is on the query the block builds, and an `@expr/query` or `@expr/unbound_query` written in `from` runs as a subquery with the `LIMIT` around it, so ClickHouse sends at most `limit` + 1 rows. ClickHouse still finishes the fold's aggregation; the limit saves the transfer and the tree's layout. A `from` that names a context entry, `@expr/get`, or inline data is limited in memory, after its rows arrive, so other blocks that read the same entry share one result. An authored query in `from` cannot end in `FORMAT`.
- **`value`** is the node's total, already scaled by the query (samples, CPU time, bytes). It must be at least the sum of its callees' values. **`self`** is optional; without it, self is `value` minus the callees' values, which includes trimmed callees. `scales.value.format` formats both in the tooltip and the search summary, and defaults to the column's declared format.
- **`color`** drives the fill through `scales.color`. For OTel frame types use `"range": { "palette": "profile_frame_type" }`, and map frames the query could not symbolize to `unsymbolized`. Without `color`, each label gets a warm colour from a hash of its text, so a function keeps its colour across panels.
- **`detail`** adds a line to the tooltip, such as `file:line`. Building it from file and line arrays adds about 40% to the fold's query time.
- **Menu.** Click or right-click a frame for **Zoom to frame**, **Open details**, **Open link**, and **Copy name**.
- **Zoom.** **Zoom to frame** zooms into the frame; its callers stay drawn above it, faded. Turn on **Click to zoom** above the chart to zoom with a plain click: click the frame again to return to the previous zoom, or click a caller to zoom out to it. `Cmd` or `Ctrl` with the mouse wheel, or a trackpad pinch, zooms around the pointer. A horizontal swipe pans a zoomed view. **Reset zoom** or `Escape` returns to the root. A refresh keeps the zoom on the same chain of labels.
- **Drag.** Drag outside the frames to pan a zoomed view and to scroll the rows. The pointer shows a hand where a drag can move the view.
- **Search.** The search box takes a case-insensitive regular expression, highlights the matching frames, and shows their share of the total, counting nested matches once.
- **`node_trigger`** takes the same arms as a [table row trigger](#blocktable). `click` opens a triggerable, such as a drawer, with the frame's row fields in scope. `link` resolves a link target against the frame's row. `peek` does both: an unmodified click opens the triggerable, and a modified click, a middle click, and the browser's menu follow the link. The action appears as a button at the right end of the hovered frame, on frames wide enough to hold it, and in the frame's menu. `as` publishes the frame whose triggerable opened as a one-row table (`selected`).

The query below folds stacks stored leaf first, as OTel profiles store them, so it reverses them with `arrayReverse`. `profile_stacks` stands for a table with one row per sampled stack, holding `frames`, `frame_types`, and `samples`.

- **Node ids.** Each node's id is the running sum (`arrayCumSum`) of its path's label hashes, each salted with its depth, so every prefix of a stack gets an id in one pass. Building the path with `arrayFold` and `arrayPushBack` copies the array at every level, which is quadratic in stack depth. The id determines the parent and the label, so the query groups by `node_id` alone and reads them with `any`.
- **Total.** The trim threshold takes the total from a window sum (`sum(weight) OVER ()`) computed alongside the stacks. ClickHouse inlines a CTE at each reference, so a scalar subquery such as `(SELECT sum(weight) FROM stacks)` in `HAVING` runs the per-stack aggregation a second time.
- **Weight name.** Give the stack weight a name other than `value`: ClickHouse resolves an alias before a column of the same name, so `sum(value) AS value` fails.

```json
{
  "@block/flamegraph": {
    "title": "CPU time",
    "from": {
      "@expr/query": "WITH stacks AS (SELECT arrayReverse(frames) AS path_frames, arrayReverse(any(frame_types)) AS path_types, sum(samples) AS weight FROM profile_stacks GROUP BY frames), paths AS (SELECT path_frames, path_types, weight, sum(weight) OVER () AS total, arrayCumSum(arrayMap((frame, position) -> cityHash64(position, frame), path_frames, arrayEnumerate(path_frames))) AS path FROM stacks) SELECT path[depth] AS node_id, any(if(depth = 1, NULL, path[depth - 1])) AS parent_id, any(path_frames[depth]) AS label, any(path_types[depth]) AS frame_type, sum(weight) AS value, sumIf(weight, depth = length(path_frames)) AS self FROM paths ARRAY JOIN arrayEnumerate(path_frames) AS depth GROUP BY node_id HAVING value >= any(total) * 0.001"
    },
    "node_id": "node_id",
    "parent_id": "parent_id",
    "label": "label",
    "value": "value",
    "self": "self",
    "color": "frame_type",
    "scales": { "color": { "range": { "palette": "profile_frame_type" } } }
  }
}
```

## `@block/timeline`

`@block/timeline` displays detection events such as alert transitions, change points, deploys, and error bursts. Use `rail` for events on a shared horizontal time axis. Use `tall` for a latest-first feed beside a center rail. The tall layout also accepts an `append` block and the `compact`, `row_height`, and `overflow.cap` options.

Both layouts accept `x1` for event time, `label` for display text, and `severity` (`critical`, `warning`, `ok`, `info`, or `neutral`). They also accept `detail` for hover-card text, `transition` for an alert-transition badge in the feed, `before` and `after` for a change pair, `window` and `x2` for event spans, and `defer` for additional columns joined onto event rows. `event_trigger` sets what activating an event does; see below. `as` publishes named outputs. Timeline events and plot annotations use the shared `annotation_severity` palette.

The rail adds two props derived from the events. **`labels`** places captions above and below the strip, one for each row in a labels table. Without a `pipeline`, the events table supplies the labels: `"labels": { "text": "caption" }` gives each event with a non-empty `caption` its own label. With a `pipeline`, its operators run over the events table, typically through a from-less `@expr/query` that groups, sorts, and limits rows. The rail places labels in table order and drops labels that cannot fit a tier near their moment. Sorting by severity therefore keeps the critical captions. A pipelined label covers events whose `on` columns match its own, using the same shape as `defer.on`. When both `[x1, x2]` are set, the span further narrows the covered events. `count` adds `×N` to the caption. Captions and `fy` row titles omit the prefix shared by all captions or row titles when it ends at a `/` or `,`. `side` names a column containing `above` or `below` to fix the label to that side; other labels can use either side. Labels default to above the rail, which sits at the bottom of the strip. A label fixed below the rail splits the strip between both sides. When `x` is omitted, the label sits at its earliest covered event. When `severity` is omitted, the label uses the highest covered severity. A connector joins each label to every covered event visible on the strip. If none are visible, the connector ends at the label's moment.

**`chips`** is a row of toggle chips above the strip, one per row of a chips table built the same way. Each chip shows its `label`, `count`, and `severity`, and covers the events matching its `on` columns (the `label` column when omitted). Clicking a chip hides its events and their windows, and the captions whose events are all hidden, on that rail only. Chips stay on one row. Chips that do not fit move into a `+N` menu in table order; selecting an entry toggles its chip. Hovering a window picks its event when no marker is near, and the tooltip shows the window's start, end, and duration.

**`fy`** assigns events to rows that share one time axis. It names a column in the events table; each distinct reading becomes a row of markers titled with that reading. Row titles appear in a left gutter. Titles wider than 96 px are truncated, and hovering shows the full title. The query must include an event row for each event and its `fy` value selects that event's row.

With `fy`, `labels.pipeline` runs once per row over that row's events. Each resulting caption appears in that row. `chips` cover events across all rows. `scales.fy` accepts three options with the same meanings as on `@block/plot`: `domain` sets row order, keeps listed rows with no events, and omits events whose readings are not listed; `axis: false` hides row titles; `row_height` (such as `"20r"`) sets each row's height. Without `row_height`, rows divide the height below the panel header and chips. Allow about `10r` per row for one caption tier or `16r` for two. Increase `height` when adding rows.

```json
{
  "fy": "kind",
  "scales": { "fy": { "domain": ["Alerts", "Changes"] } }
}
```

`event_trigger` sets what activating an event does, using the same arms as a [table row trigger](#blocktable). `click` opens a triggerable with the event's row bound. `link` makes each event navigable from its row. `peek` supports both actions.

Rail captions can use a separate `labels.trigger`, resolved against the label's row. Without `labels.trigger`, a caption uses the `click` arm of `event_trigger`; the block's `link` arm does not apply. This example links events to alert pages and captions to rule pages:

```json
{
  "event_trigger": {
    "link": {
      "route": { "route": "alerts/{AlertId}", "params": { "AlertId": { "@expr/get": "alert_id" } } }
    }
  },
  "labels": {
    "pipeline": [
      {
        "@expr/query": {
          "select": [{ "as": { "rule": "rule", "n": "count()" } }],
          "group_by": "rule"
        }
      }
    ],
    "text": "rule",
    "on": "rule",
    "trigger": {
      "link": {
        "route": { "route": "rules/{Rule}", "params": { "Rule": { "@expr/get": "rule" } } }
      }
    }
  }
}
```

```json
{
  "@block/timeline": {
    "rail": {
      "from": {
        "@expr/query": {
          "from": "changes",
          "select": [
            {
              "as": {
                "at": "Timestamp",
                "title": "concat(ChangedValue, ' shifted ', ChangeDirection)",
                "valueBefore": "ChangeValueBefore",
                "valueAfter": "ChangeValueAfter"
              }
            }
          ]
        }
      },
      "x1": "at",
      "label": "title",
      "before": "valueBefore",
      "after": "valueAfter",
      "labels": {
        "pipeline": [
          {
            "@expr/query": {
              "select": [{ "as": { "title": "title", "events": "count()" } }],
              "group_by": "title"
            }
          }
        ],
        "text": "title",
        "count": "events",
        "on": "title"
      }
    }
  }
}
```

## `@block/kv`

A `@block/kv` renders a one-row table as label/value pairs, often in a drawer opened from a table or waterfall click. Set `from` to the one-row table and list the pairs in `columns`. Column definitions use the same shapes as `@block/table`, except a string `value` names a field in the record rather than SQL; a value can be a field, format, template, or block. Use `sections` instead of `columns` to group pairs under headings. Each section takes a `title` and its own column list.

In the default direction, values align right and dotted rules separate adjacent pairs. A block value can use up to two thirds of the row. Content-sized blocks such as badges stay at the right edge, while width-filling blocks such as `@block/progress` fill the available value space. The shared value width keeps progress rows aligned. Labels and values stay on one line. Text that does not fit ends in an ellipsis; hovering it shows the full text in a tooltip. A long label truncates before its value.

Set `"direction": "row"` to render a horizontal strip with vertical separators. The strip wraps between complete pairs, and block values such as badges center on their labels. Set `"variant": "outline"` to add a square border and internal padding around the record.

```json
{
  "@block/kv": {
    "from": "selected",
    "columns": [
      { "title": "Span", "value": "SpanName" },
      { "title": "Duration", "value": "Duration", "format": "duration" }
    ]
  }
}
```

## `@block/session`

Renders an agent conversation — user turns, assistant replies, tool use — as a threaded timeline, from a table with one row per content block. Point `from` at the rows; the block reads well-known columns (`SessionId`, `Timestamp`, `SessionRole`, `Type`, `Content`, token counts, and so on), each overridable with a prop of the same name when your columns are named differently. Copy the working example from `@frames/@claude_code/sessions/` — the shipped Claude Code session detail page — rather than starting from scratch.

## `@block/workflows`

`@block/workflows` renders configured workflows as a table. It reads definitions from the workspace and joins run history from `@core/views/workflows`. Run columns include the last run, outcome, run and failure counts, and duration.

The `scope` prop selects workflows by the route that hosts each definition, as `filter.owner` does for [`@expr/from_workflows`](../expressions/queries.md#workspace-catalogs):

- `frame` (default) lists workflows hosted by the route rendering the block. On an inherited `+/` route, that is the host route.
- `subtree` includes workflows hosted by routes below it.
- `all` lists workflows from the workspace and adds a Frame column.

The list updates when a workflow file changes. The block passes `columns`, `row_trigger`, `compact`, `overflow`, `sort`, `empty`, `as`, and `content_height` to `@block/table`. A `columns` override or a `row_trigger` drawer can use the `@expr/from_workflows` columns and run fields (`RunCount`, `FailureCount`, `LastRunAt`, `LastOutcome`, `LastError`, `LastRunDurationMs`, `LastPhaseMs`, `RunDurationP95`). Run history uses the host frame's time range. Host-frame filters do not apply to the run query.

```json
{ "@block/workflows": { "title": "Detections", "scope": "subtree" } }
```

A workspace-wide list whose rows open the definition:

```json
{
  "@block/workflows": {
    "scope": "all",
    "row_trigger": {
      "click": {
        "@block/drawer": {
          "title": { "@expr/get_context": "Title" },
          "@block/kv": {
            "from": "row",
            "columns": [
              { "title": "Ref", "value": "Ref" },
              { "title": "Schedule", "value": "Schedule" },
              { "title": "Last error", "value": "LastError" }
            ]
          }
        }
      }
    },
    "as": { "selected": "row" }
  }
}
```

## `@block/progress`

A bar for a bounded ratio — disk usage, error budget burndown, a step counter. Give it a fraction between 0 and 1.

```json
{ "@block/progress": { "value": 0.72 } }
```

`prepend` and `append` render text on the left and right of the bar, vertically aligned with it. Use them for a metric name and its current value, or for start and end labels around the bar. The bar is at least 24px wide. When the labels do not fit beside it, they shrink and end in an ellipsis.

```json
{ "@block/progress": { "value": 0.72, "prepend": "Disk", "append": "72%" } }
```

Progress bars that sit directly in one column, in one table column or in one `@block/kv` section share their columns: when space permits, the `prepend` labels take the width of the widest one, as do the `append` labels, and every bar starts and ends at the same place. When space is limited, the labels shrink and truncate. A `@block/progress` nested inside another block (a panel, a nested stack) lays out on its own.
