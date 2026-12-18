import { describe, it, expect } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import { frameDocumentKind } from '../document/frame_document_kind.ts';
import { pageDocumentKind } from '../document/page_document_kind.ts';
import { MergedDocument } from '../document/merged_document.ts';
import { FrameValidationError } from './frame_store_errors.ts';
import { validateFrameDefinition } from './validate_frame_definition.ts';
import { validatePageDefinition } from './validate_page_definition.ts';

/**
 * Snapshot tests for the user-facing diagnostics produced by
 * `frameDefinitionSchema` on common authoring mistakes.
 *
 * Each case starts from a minimal valid frame, applies one realistic
 * deviation (typo, wrong type, missing field, …), and snapshots the
 * resulting `(pointer, message)` issue list. Run with `-u` to refresh
 * after intentional schema changes.
 *
 * The snapshots make every schema-shape change visible in the PR diff:
 * if a refactor improves diagnostics (fewer issues per mistake, crisper
 * message, better pointer) the diff shows it; if it regresses (issue
 * count explodes, pointers shift, message wording changes) the diff
 * catches it.
 */

function baseFrame(): FrameDefinition {
  return {
    view: { tables: {} },
  };
}

/** A minimal valid page, for the mistakes that live in a page rather than a frame. */
function basePage(): Record<string, unknown> {
  return { title: 'Test', page: { '@block/fragment': null } };
}

interface IssueShape {
  pointer: string;
  message: string;
}

function issuesFor(definition: unknown): IssueShape[] {
  const document = MergedDocument.fromText(frameDocumentKind, JSON.stringify(definition, null, 2), {
    path: '@frames/test.frame.json',
    cached: testInterning.cached,
  });
  try {
    validateFrameDefinition(document, 'frame');
  } catch (error) {
    if (FrameValidationError.is(error)) {
      return error.issues.map((issue) => ({
        pointer: issue.pointer,
        message: issue.message,
      }));
    }
    throw error;
  }
  return [];
}

/** {@link issuesFor} for a `*.page.json` — block mistakes live in a page. */
function pageIssuesFor(definition: unknown): IssueShape[] {
  const document = MergedDocument.fromText(pageDocumentKind, JSON.stringify(definition, null, 2), {
    path: '@frames/test.page.json',
    cached: testInterning.cached,
  });
  try {
    validatePageDefinition(document, 'page');
  } catch (error) {
    if (FrameValidationError.is(error)) {
      return error.issues.map((issue) => ({ pointer: issue.pointer, message: issue.message }));
    }
    throw error;
  }
  return [];
}

describe('frame schema diagnostics', () => {
  it('baseline: minimal valid frame produces no issues', () => {
    expect(issuesFor(baseFrame())).toMatchInlineSnapshot(`[]`);
  });

  describe('block-key mistakes', () => {
    it('typo: @block/stats instead of @block/stat', () => {
      const page = basePage();
      page.page = { '@block/stats': { title: 't', value: 1 } } as unknown as Block;
      expect(pageIssuesFor(page)).toMatchInlineSnapshot(`
        [
          {
            "message": "Instance does not match any of ["@block/accordion","@block/badge","@block/banner","@block/box","@block/button","@block/case","@block/checkbox","@block/code","@block/form","@block/column","@block/context","@block/crosshair","@block/drawer","@block/fragment","@block/grid","@block/icon","@block/link","@block/md","@block/page","@block/panel","@block/plot","@block/progress","@block/redirect","@block/row","@block/sidebar","@block/stack","@block/steps","@block/switch","@block/outlet","@block/tabs","@block/text","@block/tooltip","@block/foreach","@block/option","@block/facet","@block/field_filter","@block/filter_bar","@block/pagination","@block/timerange","@block/search","@block/query_bar","@block/cycle","@block/table","@block/waterfall","@block/flamegraph","@block/timeline","@block/graph","@block/treemap","@block/waffle","@block/arc","@block/stat","@block/kv","@block/session","@block/workflows","@block/from_block_json","@block/layers","@block/lazy","@block/use","@block/use_lazy","@block/filter_context","@block/frame"].",
            "pointer": "/page/@block~1stats",
          },
        ]
      `);
    });

    it('unknown block kind', () => {
      const page = basePage();
      page.page = { '@block/nonexistent': null } as unknown as Block;
      expect(pageIssuesFor(page)).toMatchInlineSnapshot(`
        [
          {
            "message": "Instance does not match any of ["@block/accordion","@block/badge","@block/banner","@block/box","@block/button","@block/case","@block/checkbox","@block/code","@block/form","@block/column","@block/context","@block/crosshair","@block/drawer","@block/fragment","@block/grid","@block/icon","@block/link","@block/md","@block/page","@block/panel","@block/plot","@block/progress","@block/redirect","@block/row","@block/sidebar","@block/stack","@block/steps","@block/switch","@block/outlet","@block/tabs","@block/text","@block/tooltip","@block/foreach","@block/option","@block/facet","@block/field_filter","@block/filter_bar","@block/pagination","@block/timerange","@block/search","@block/query_bar","@block/cycle","@block/table","@block/waterfall","@block/flamegraph","@block/timeline","@block/graph","@block/treemap","@block/waffle","@block/arc","@block/stat","@block/kv","@block/session","@block/workflows","@block/from_block_json","@block/layers","@block/lazy","@block/use","@block/use_lazy","@block/filter_context","@block/frame"].",
            "pointer": "/page/@block~1nonexistent",
          },
        ]
      `);
    });

    it('no block key (empty object)', () => {
      const page = basePage();
      page.page = {} as unknown as Block;
      expect(pageIssuesFor(page)).toMatchInlineSnapshot(`
        [
          {
            "message": "Instance does not have at least 1 properties.",
            "pointer": "/page",
          },
          {
            "message": "Unknown variant; expected one of: @block/accordion, @block/arc, @block/badge, @block/banner, @block/box, @block/button, @block/case, @block/checkbox, @block/code, @block/column, @block/context, @block/crosshair, @block/cycle, @block/drawer, @block/facet, @block/field_filter, @block/filter_bar, @block/filter_context, @block/flamegraph, @block/foreach, @block/form, @block/fragment, @block/frame, @block/from_block_json, @block/graph, @block/grid, @block/icon, @block/kv, @block/layers, @block/lazy, @block/link, @block/md, @block/option, @block/outlet, @block/page, @block/pagination, @block/panel, @block/plot, @block/progress, @block/query_bar, @block/redirect, @block/row, @block/search, @block/session, @block/sidebar, @block/stack, @block/stat, @block/steps, @block/switch, @block/table, @block/tabs, @block/text, @block/timeline, @block/timerange, @block/tooltip, @block/treemap, @block/use, @block/use_lazy, @block/waffle, @block/waterfall, @block/workflows",
            "pointer": "/page",
          },
        ]
      `);
    });

    it('two block keys on a single node', () => {
      const page = basePage();
      page.page = {
        '@block/stat': { title: 't', value: 1 },
        '@block/badge': 'oops',
      } as unknown as Block;
      expect(pageIssuesFor(page)).toMatchInlineSnapshot(`
        [
          {
            "message": "Instance has more than 1 properties.",
            "pointer": "/page",
          },
          {
            "message": "Unknown variant; expected one of: @block/accordion, @block/arc, @block/banner, @block/box, @block/button, @block/case, @block/checkbox, @block/code, @block/column, @block/context, @block/crosshair, @block/cycle, @block/drawer, @block/facet, @block/field_filter, @block/filter_bar, @block/filter_context, @block/flamegraph, @block/foreach, @block/form, @block/fragment, @block/frame, @block/from_block_json, @block/graph, @block/grid, @block/icon, @block/kv, @block/layers, @block/lazy, @block/link, @block/md, @block/option, @block/outlet, @block/page, @block/pagination, @block/panel, @block/plot, @block/progress, @block/query_bar, @block/redirect, @block/row, @block/search, @block/session, @block/sidebar, @block/stack, @block/steps, @block/switch, @block/table, @block/tabs, @block/text, @block/timeline, @block/timerange, @block/tooltip, @block/treemap, @block/use, @block/use_lazy, @block/waffle, @block/waterfall, @block/workflows",
            "pointer": "/page",
          },
        ]
      `);
    });
  });

  describe('prop mistakes', () => {
    it('misspelled prop: titel instead of title', () => {
      const page = basePage();
      page.page = {
        '@block/stat': { titel: 'Total', value: 42 },
      } as unknown as Block;
      expect(pageIssuesFor(page)).toMatchInlineSnapshot(`
        [
          {
            "message": "Instance does not have required property "title".",
            "pointer": "/page/@block~1stat",
          },
          {
            "message": "Unexpected property "titel"",
            "pointer": "/page/@block~1stat",
          },
        ]
      `);
    });

    it('wrong type: stat.title is a boolean', () => {
      const page = basePage();
      page.page = {
        '@block/stat': { title: true, value: 1 },
      } as unknown as Block;
      expect(pageIssuesFor(page)).toMatchInlineSnapshot(`
        [
          {
            "message": "No matching shape; expected a number or object or string.",
            "pointer": "/page/@block~1stat/title",
          },
        ]
      `);
    });

    it('extra prop: stat.colour (typo for color)', () => {
      const page = basePage();
      page.page = {
        '@block/stat': { title: 't', value: 1, colour: 'success' },
      } as unknown as Block;
      expect(pageIssuesFor(page)).toMatchInlineSnapshot(`
        [
          {
            "message": "Unexpected property "colour"",
            "pointer": "/page/@block~1stat",
          },
        ]
      `);
    });

    it('missing required prop: stat.value removed', () => {
      const page = basePage();
      page.page = { '@block/stat': { title: 't' } } as unknown as Block;
      expect(pageIssuesFor(page)).toMatchInlineSnapshot(`
        [
          {
            "message": "Instance does not have required property "value".",
            "pointer": "/page/@block~1stat",
          },
        ]
      `);
    });
  });

  describe('expression mistakes', () => {
    it('expression typo: @expr/gett instead of @expr/get', () => {
      const page = basePage();
      page.page = {
        '@block/stat': { title: 't', value: { '@expr/gett': 'x' } as unknown as number },
      } as unknown as Block;
      // One diagnostic, listing exactly what this slot admits: the position
      // references the narrowed `Expression` head rather than `allOf`-ing an
      // admitted-id list onto the broad union, so the broad union no longer
      // reports the same typo against every id alongside it.
      expect(pageIssuesFor(page)).toMatchInlineSnapshot(`
        [
          {
            "message": "Instance does not match any of ["@expr/literal","@expr/state","@expr/url_state","@expr/local_state","@expr/workflow_state","@expr/handlebars","@expr/get_context","@expr/context_state","@expr/get","@expr/query","@expr/paired_query","@expr/range_query","@expr/unbound_query","@expr/timeseries_query","@expr/object","@expr/spread","@expr/pick","@expr/omit","@expr/case","@expr/color","@expr/command","@expr/resolve","@expr/struct/query","@expr/timerange","@expr/data_table","@expr/from_arrays","@expr/from_arrow","@expr/from_columns","@expr/from_connectors","@expr/from_view_measures","@expr/from_view_tables","@expr/from_csv","@expr/from_json","@expr/from_resources","@expr/from_rows","@expr/from_secrets","@expr/from_settings","@expr/from_templates","@expr/from_workflows","@expr/empty_table","@expr/scalar","@expr/context","@expr/use","@expr/use_lazy","@expr/baseline","@expr/changes","@expr/densify","@expr/derive","@expr/merge_map","@expr/map","@expr/filter","@expr/unnest","@expr/nest","@expr/grouping_set","@expr/cel","@expr/json_parse","@expr/from_expression_json","@expr/pipeline","@expr/secret"].",
            "pointer": "/page/@block~1stat/value/@expr~1gett",
          },
        ]
      `);
    });

    it('query missing required `from`', () => {
      const page = basePage();
      page.page = {
        '@block/context': {
          extend: { total: { '@expr/query': { select: { as: { x: 'count()' } } } } },
          '@block/stat': { title: 't', value: { '@expr/get_context': 'total' } },
        },
      } as unknown as Block;
      expect(pageIssuesFor(page)).toMatchInlineSnapshot(`
        [
          {
            "message": "No matching shape; expected a string or an object with "from" or an object with "sql" or an object with "union_all".",
            "pointer": "/page/@block~1context/extend/total/@expr~1query",
          },
        ]
      `);
    });

    it('query with both from and union_all', () => {
      const page = basePage();
      page.page = {
        '@block/context': {
          extend: {
            total: {
              '@expr/query': { from: 'spans', union_all: [{ query: { from: 'a' } }, 'b'] },
            },
          },
          '@block/stat': { title: 't', value: { '@expr/get_context': 'total' } },
        },
      } as unknown as Block;
      expect(pageIssuesFor(page)).toMatchInlineSnapshot(`
        [
          {
            "message": ""union_all" cannot be combined with "from"",
            "pointer": "/page/@block~1context/extend/total/@expr~1query/union_all",
          },
        ]
      `);
    });

    // The structured branch matches its shape and objects only to the typo, so
    // it wins outright — the sql/plain-string alternatives never applied and
    // their misses would bury the one line the author needs.
    it('query with a misspelled option: resolutoin instead of resolution', () => {
      const page = basePage();
      page.page = {
        '@block/context': {
          extend: {
            total: {
              '@expr/query': {
                from: 'spans',
                select: { as: { x: 'count()' } },
                resolutoin: 'high',
              },
            },
          },
          '@block/stat': { title: 't', value: { '@expr/get_context': 'total' } },
        },
      } as unknown as Block;
      expect(pageIssuesFor(page)).toMatchInlineSnapshot(`
        [
          {
            "message": "Unexpected property "resolutoin"",
            "pointer": "/page/@block~1context/extend/total/@expr~1query",
          },
        ]
      `);
    });
  });

  describe('top-level mistakes', () => {
    it('a title, which belongs on the page beside the frame', () => {
      const frame = baseFrame();
      (frame as unknown as { title: unknown }).title = 'Services';
      expect(issuesFor(frame)).toMatchInlineSnapshot(`
        [
          {
            "message": "Unexpected property "title"",
            "pointer": "",
          },
        ]
      `);
    });

    it('missing required: no view', () => {
      const frame = baseFrame() as Partial<FrameDefinition>;
      delete frame.view;
      expect(issuesFor(frame)).toMatchInlineSnapshot(`
        [
          {
            "message": "Instance does not have required property "view".",
            "pointer": "",
          },
        ]
      `);
    });

    it('unknown top-level field', () => {
      const frame = baseFrame() as Partial<FrameDefinition> & { unexpected?: string };
      frame.unexpected = 'oops';
      expect(issuesFor(frame)).toMatchInlineSnapshot(`
        [
          {
            "message": "Unexpected property "unexpected"",
            "pointer": "",
          },
        ]
      `);
    });
  });

  describe('nested mistakes', () => {
    it('error deep inside grid > stat', () => {
      const page = basePage();
      page.page = {
        '@block/grid': {
          items: [{ '@block/stat': { title: true, value: 1 } }],
        },
      } as unknown as Block;
      expect(pageIssuesFor(page)).toMatchInlineSnapshot(`
        [
          {
            "message": "No matching shape; expected a number or object or string.",
            "pointer": "/page/@block~1grid/items/0/@block~1stat/title",
          },
        ]
      `);
    });

    it('non-block string in items array', () => {
      const page = basePage();
      page.page = {
        '@block/grid': { items: ['not a block'] },
      } as unknown as Block;
      expect(pageIssuesFor(page)).toMatchInlineSnapshot(`
        [
          {
            "message": "Instance type "string" is invalid. Expected "object".",
            "pointer": "/page/@block~1grid/items/0",
          },
        ]
      `);
    });
  });
});
