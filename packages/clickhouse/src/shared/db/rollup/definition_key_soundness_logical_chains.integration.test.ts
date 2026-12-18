import { describe, expect, it } from 'vitest';
import {
  boolAsUInt8,
  column,
  definitionKey,
  difference,
  literal,
  permutations,
  summary,
  useOperandTables,
} from '../../testing/definition_key_operands.ts';

// Checks whether reordered and regrouped AND/OR chains return the same values in ClickHouse.

const tables = useOperandTables();

describe('definition keys on ClickHouse', () => {
  it('reorders AND and OR chains exactly, and regroups them up to Bool typing', async () => {
    const operands = [
      column('UInt8'),
      column('Int64'),
      column('Float64'),
      column('Bool'),
      column('Nullable(UInt8)'),
      column('Nullable(Bool)'),
      column('Nullable(Float64)'),
      literal('NULL'),
      literal('0'),
      literal('2'),
      literal('nan'),
      literal('true'),
    ];
    let compared = 0;
    const reordered: string[] = [];
    const regroupedValues: string[] = [];
    const regroupedTypes = new Set<string>();
    for (const operator of ['and', 'or']) {
      for (const a of operands) {
        for (const b of operands) {
          for (const c of operands) {
            const flat = permutations([0, 1, 2]).map(
              (order) => (r: string[]) => `${operator}(${order.map((i) => r[i]).join(', ')})`,
            );
            const nested = [
              (r: string[]) => `${operator}(${r[0]}, ${operator}(${r[1]}, ${r[2]}))`,
              (r: string[]) => `${operator}(${operator}(${r[0]}, ${r[1]}), ${r[2]})`,
              (r: string[]) => `${operator}(${r[2]}, ${operator}(${r[1]}, ${r[0]}))`,
            ];
            const { texts, keys, outcomes } = await tables.evaluateForms(
              [a, b, c],
              [...flat, ...nested],
            );
            compared += 1;
            expect(new Set(keys).size).toBe(1);
            const label = `${operator}(${a.label}, ${b.label}, ${c.label})`;
            if (new Set(outcomes.slice(0, flat.length).map(summary)).size > 1) {
              reordered.push(label);
            }
            if (new Set(outcomes.map((outcome) => summary(boolAsUInt8(outcome)))).size > 1) {
              regroupedValues.push(label);
            }
            for (const [k, outcome] of outcomes.entries()) {
              if (difference(outcome, outcomes[0]!) !== 'alike') {
                regroupedTypes.add(`${texts[k]} ≠ ${texts[0]}: ${label}`);
              }
            }
          }
        }
      }
    }
    expect(compared).toBeGreaterThan(0);
    expect(reordered).toEqual([]);
    expect(regroupedValues).toEqual([]);
    // ClickHouse returns Bool when an AND/OR call has a non-nullable Bool operand.
    const [grouped, flat] = await Promise.all([
      tables.evaluate(`SELECT toTypeName(and(toUInt8(1), and(true, toNullable(toUInt8(1)))))`),
      tables.evaluate(`SELECT toTypeName(and(toUInt8(1), true, toNullable(toUInt8(1))))`),
    ]);
    expect([summary(grouped), summary(flat)]).toEqual([
      '{"toTypeName(and(toUInt8(1), and(true, toNullable(toUInt8(1)))))":"Nullable(UInt8)"}\n',
      '{"toTypeName(and(toUInt8(1), true, toNullable(toUInt8(1))))":"Nullable(Bool)"}\n',
    ]);
    expect(regroupedTypes.size).toBeGreaterThan(0);
  }, 300_000);

  it('can change errors through AND/OR reordering without changing returned rows', async () => {
    const table = `${tables.database}.short_circuit`;
    await tables.command(
      `CREATE TABLE ${table} (x Int32, s String, n Nullable(Int32), f Float64) ENGINE = MergeTree ORDER BY tuple()`,
    );
    await tables.command(
      `INSERT INTO ${table} VALUES (0, '1', NULL, nan), (1, 'a', 0, 0.5), (2, '', 2, 1), ` +
        `(5, '5', NULL, 0), (10, '10', 5, -1), (-3, '-3', -3, 2), (7, '7', 1, 0.7), (8, 'x', 0, nan)`,
    );
    const predicates = [
      'x != 0',
      'x = 0',
      'x > 1',
      'intDiv(10, x) > 1',
      "s != 'a'",
      'toUInt8(s) > 0',
      'n > 0',
      'isNull(n)',
      'n != 0',
      'intDiv(10, n) > 1',
      'f > 0.5',
      'f = f',
      'x != 5',
      'throwIf(x = 5) = 0',
      'rowNumberInBlock() > 2',
      'blockSize() > 3',
    ];
    const chains: string[][] = [];
    for (const [i, p] of predicates.entries()) {
      for (const [j, q] of predicates.entries()) {
        if (j > i) {
          chains.push([p, q]);
        }
        for (const r of predicates.slice(Math.max(i, j) + 1)) {
          if (j > i && [p, q, r].some((predicate) => /intDiv|toUInt8|throwIf/.test(predicate))) {
            chains.push([p, q, r]);
          }
        }
      }
    }
    const changed: string[] = [];
    let compared = 0;
    for (const operator of ['and', 'or']) {
      for (const chain of chains) {
        const texts = permutations(chain).map((order) => `${operator}(${order.join(', ')})`);
        expect(new Set(texts.map(definitionKey)).size).toBe(1);
        const outcomes = await Promise.all(
          texts.map((text) =>
            tables.evaluate(`SELECT toTypeName(${text}) AS type, ${text} AS value FROM ${table}`),
          ),
        );
        compared += 1;
        const rows = new Set(outcomes.filter((outcome) => 'rows' in outcome).map(summary));
        if (rows.size > 1) {
          changed.push(texts.join(' / '));
        }
      }
    }
    expect(compared).toBeGreaterThan(0);
    expect(changed).toEqual([]);
    // Force lazy evaluation to test which operand order masks division by zero.
    for (const [safe, unsafe] of [
      ['and(x != 0, intDiv(10, x) > 1)', 'and(intDiv(10, x) > 1, x != 0)'],
      ['or(x = 0, intDiv(10, x) > 1)', 'or(intDiv(10, x) > 1, x = 0)'],
    ] as const) {
      const evaluate = (text: string) =>
        tables.evaluate(
          `SELECT ${text} FROM ${table} SETTINGS short_circuit_function_evaluation = 'force_enable'`,
        );
      expect(await evaluate(safe)).toHaveProperty('rows');
      expect(summary(await evaluate(unsafe))).toBe('throws 153 ILLEGAL_DIVISION');
    }
  }, 300_000);
});
