import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { hashBytes128 } from '@noemata/std/murmur_hash3.ts';
import { NodeRead } from '../node_read.ts';
import { q, type QueryCSENode, type QueryExpressionNode } from '../query_node.ts';
import { countingBuilds } from '../testing/counting_builds.ts';
import { expandInvocations } from '../testing/expand_invocations.ts';
import { ConflictingCommonExpressionError } from './compile_errors.ts';
import { withEntry } from './view_spec.ts';
import { scalarWithEntries, structuralKey, structuralOrder } from './with_entries.ts';

/** The candidate `name` of `body` with its entry. */
function scalar(name: string, body: QueryExpressionNode): QueryCSENode {
  return withEntry(q.cached, name, body);
}

describe('scalarWithEntries', () => {
  const entries: QueryCSENode[] = [
    scalar('a', q.uncached.call('count')),
    scalar('b', q.uncached.call('count')),
    scalar('c', q.uncached.number(1)),
  ];

  test('emits the kept entries in order, chaining a duplicate body to its first name', () => {
    expect(scalarWithEntries(testInterning.cached, entries)).toEqual([
      q.uncached.cse(q.uncached.unqualifiedIdentifier('a'), q.uncached.call('count')),
      q.uncached.cse(q.uncached.unqualifiedIdentifier('b'), q.uncached.ident('a')),
      q.uncached.cse(q.uncached.unqualifiedIdentifier('c'), q.uncached.number(1)),
    ]);
  });

  test('emits a name bound twice to one body once, and rejects two bodies under one name', () => {
    const same: QueryCSENode[] = [
      scalar('a', q.uncached.call('count')),
      scalar('a', q.uncached.call('count')),
    ];
    expect(scalarWithEntries(testInterning.cached, same)).toEqual([
      q.uncached.cse(q.uncached.unqualifiedIdentifier('a'), q.uncached.call('count')),
    ]);
    const different: QueryCSENode[] = [
      scalar('a', q.uncached.call('count')),
      scalar('a', q.uncached.call('sum', [q.uncached.ident('n')])),
    ];
    expect(() => scalarWithEntries(testInterning.cached, different)).toThrow(
      ConflictingCommonExpressionError,
    );
  });

  test('keeps two bodies apart when they bind different values', () => {
    const bound: QueryCSENode[] = [
      scalar('a', q.uncached.param('p', 1, 'int64')),
      scalar('b', q.uncached.param('p', 2, 'int64')),
    ];
    expect(scalarWithEntries(testInterning.cached, bound)).toEqual([
      q.uncached.cse(q.uncached.unqualifiedIdentifier('a'), q.uncached.param('p', 1, 'int64')),
      q.uncached.cse(q.uncached.unqualifiedIdentifier('b'), q.uncached.param('p', 2, 'int64')),
    ]);
  });
});

/** The structural-key hash of `text`. */
function hashText(text: string): string {
  const bytes = new TextEncoder().encode(text);
  return hashBytes128(bytes, 0, bytes.length);
}

describe('structuralKey', () => {
  test('writes escaped strings, numbers, bigints, dates, and omitted members as before', () => {
    // The expected texts and keys come from the string encoder that preceded the byte encoder.
    const nodes = {
      quoted: q.uncached.string('say "hi"\\ \u0001 naïve ✓ 😀'),
      numbers: q.uncached.call('f', [
        q.uncached.number(-0),
        q.uncached.number(1e21),
        q.uncached.number(0.1),
      ]),
      param: q.uncached.param(
        'p',
        {
          big: 12n,
          at: new Date(0),
          skip: undefined,
          list: [undefined, 1],
          node: q.uncached.ident('a'),
        },
        'json',
      ),
    };
    const keyed = Object.fromEntries(
      Object.entries(nodes).map(([name, node]) => [
        name,
        { order: structuralOrder(node), key: structuralKey(node) },
      ]),
    );
    expect(keyed).toEqual({
      quoted: {
        order: '{"literal":{"string":{"value":"say \\"hi\\"\\\\ \\u0001 naïve ✓ 😀"}}}',
        key: 'a6e66a281134070511cb7208a0a71a89',
      },
      numbers: {
        order:
          '{"function_call":{"name":"f","arguments":[{"\\u0000":"bfce7d7fbb4641ed92d9b7d342c3fc2c"},{"\\u0000":"6ff769904e3f4f32a5e2add3427fa009"},{"\\u0000":"2f9f8a0e5206bf6033460d6c45c8c0f2"}]}}',
        key: '93b24001802647ff1dace9bcdf1629fc',
      },
      param: {
        order:
          '{"param":{"name":"p","value":{"big":"12n","at":"1970-01-01T00:00:00.000Z","list":[null,1],"node":{"kind":"identifier","body":"a"}},"type":"json"}}',
        key: 'a0b4085ccd6fd54461a3181dc01e0d84',
      },
    });
  });

  test('keys a payload larger than the retained buffer inside a parent', () => {
    const long = 'x'.repeat(70_000);
    const literal = `{"literal":{"string":{"value":${JSON.stringify(long)}}}}`;
    const call = (key: string) =>
      `{"function_call":{"name":"f","arguments":[{"\\u0000":"${key}"}]}}`;
    const literalKey = hashText(literal);
    expect({
      literal: structuralKey(q.uncached.string(long)) === literalKey,
      call:
        structuralKey(q.uncached.call('f', [q.uncached.string(long)])) ===
        hashText(call(literalKey)),
      after: structuralKey(q.uncached.ident('a')) === hashText('{"identifier":"a"}'),
    }).toEqual({ literal: true, call: true, after: true });
  });

  test('keeps parameter payloads as data, including expression-shaped values and nodes', () => {
    const payloads = [
      { template: 'welcome' },
      { native: { node: 'data' } },
      { template_slot: { index: 0 } },
      { kind: 'native', body: { node: 'data' } },
    ];
    const keys = payloads.map((payload) => structuralKey(q.uncached.param('p', payload, 'json')));
    const native = q.uncached.native(q.uncached.ident('a'), 'clickhouse');
    expect({
      distinct: new Set(keys).size,
      equalPayload:
        structuralKey(q.uncached.param('p', structuredClone(payloads[1]), 'json')) === keys[1],
      text:
        structuralKey(
          q.uncached.syntax.expression({ sql: '{p:JSON}', parameters: { p: payloads[1] } }),
        ) === keys[1],
      // A native wrapper is transparent as syntax and kept as data.
      syntax: structuralKey(native) === structuralKey(q.uncached.ident('a')),
      data:
        structuralKey(q.uncached.param('p', native, 'json')) ===
        structuralKey(q.uncached.param('p', q.uncached.ident('a'), 'json')),
    }).toEqual({ distinct: 4, equalPayload: true, text: false, syntax: true, data: false });
  });

  test('ignores native spellings and authored pointers and encodes bigint literals', () => {
    const plain = q.uncached.binary(q.uncached.ident('a'), { equal: {} }, q.uncached.number(1));
    const spelled = q.uncached.native(plain, 'clickhouse');
    const nested = q.uncached.call('f', [spelled, q.uncached.ident(['t', 'b'])]);
    expect({
      plain: structuralKey(plain),
      spelled: structuralKey(spelled) === structuralKey(plain),
      nested:
        structuralKey(nested) ===
        structuralKey(q.uncached.call('f', [plain, q.uncached.ident(['t', 'b'])])),
      authored:
        structuralKey(q.uncached.authored(plain, '/a')) ===
        structuralKey(q.uncached.authored(plain, '/b')),
      operands:
        structuralKey(plain) ===
        structuralKey(
          q.uncached.binary(q.uncached.number(1), { equal: {} }, q.uncached.ident('a')),
        ),
      bigint:
        structuralKey(q.uncached.param('n', 12n, 'int64')) ===
        structuralKey(q.uncached.param('n', 12, 'int64')),
    }).toEqual({
      plain: expect.stringMatching(/^[0-9a-f]{32}$/),
      spelled: true,
      nested: true,
      authored: true,
      operands: false,
      bigint: false,
    });
  });
});

describe('structuralOrder of invocations', () => {
  test('reads list, optional, and nested slots through the arguments', () => {
    const absolute = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('abs', [value]),
    );
    const template = q.template(
      { args: { list: 'expression' }, filter: { optional: 'expression' }, value: 'expression' },
      ({ args, filter, value }, tq) =>
        tq.call('f', [
          absolute.nest({ value }),
          args,
          tq.aggregate('count', { star: {} }, { filter }),
        ]),
    );
    const ident = (name: string): QueryExpressionNode => q.uncached.ident(name);
    const invocations = [
      template.bind({ args: [ident('a'), ident('b')], filter: undefined, value: ident('c') }),
      template.bind({ args: [], filter: ident('d'), value: ident('c') }),
    ];
    const plain = invocations.map((invocation) => structuralOrder(expandInvocations(invocation)));
    const { result, builds } = countingBuilds(() =>
      invocations.map((invocation) => [
        structuralOrder(invocation),
        structuralOrder(NodeRead.of(invocation)),
      ]),
    );
    expect({ result, builds }).toEqual({
      result: plain.map((order) => [order, order]),
      builds: 0,
    });
  });
});
