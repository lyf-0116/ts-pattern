import { isMatching, match, P } from '../src';

describe('runtime parity for hoisted rule tables', () => {
  const nestedRule = {
    groups: P.array(
      P.array(
        P.array({
          label: P.string,
          note: P.optional({ text: P.string }),
        })
      )
    ),
  };

  it('treats missing and explicit empty optional fields the same at any depth', () => {
    const values = [
      { groups: [[[{ label: 'a' }]]] },
      { groups: [[[{ label: 'a', note: null }]]] },
      { groups: [[[{ label: 'a', note: { text: 'n' } }]]] },
    ];

    for (const value of values) {
      expect(isMatching(nestedRule, value)).toBe(true);
    }
    expect(
      isMatching(nestedRule, {
        groups: [[[{ label: 'a', note: { text: 1 } }]]],
      })
    ).toBe(false);
  });

  it('does not let object patterns with only optional keys match arrays', () => {
    const pattern = { note: P.optional(P.string) };

    expect(isMatching(pattern as any, [])).toBe(false);
    expect(
      match<any>([])
        .with(pattern, () => 'object')
        .otherwise(() => 'fallback')
    ).toBe('fallback');
    expect(
      match<any>([1, 2, 3])
        .with({ length: 3 }, () => 'length')
        .otherwise(() => 'fallback')
    ).toBe('length');
    expect(
      match<any>(['a'])
        .with({ 0: 'a' }, () => 'index')
        .otherwise(() => 'fallback')
    ).toBe('index');
  });

  it('matches an optional trailing tuple slot after a variadic segment', () => {
    const rule = [
      { kind: 'head' },
      ...P.array({ kind: P.union('input', 'number', 'select') }),
      P.optional({ kind: 'description', text: P.string }),
    ] as const;

    expect(isMatching(rule as any, [{ kind: 'head' }])).toBe(true);
    expect(
      isMatching(rule as any, [{ kind: 'head' }, { kind: 'input' }, null])
    ).toBe(true);
    expect(
      isMatching(rule as any, [
        { kind: 'head' },
        { kind: 'input' },
        { kind: 'description', text: 'note' },
      ])
    ).toBe(true);
    expect(
      isMatching(rule as any, [{ kind: 'head' }, { kind: 'mystery' }])
    ).toBe(false);
  });

  it('returns stable results for repeated evaluations of the same rules', () => {
    const current = { groups: [[[{ label: 'a' }]]] };
    const legacy = { groups: [[[{ label: 'a', note: null }]]] };
    const expected = [true, true, false, true, true, false];
    const actual: boolean[] = [];

    for (let i = 0; i < 100; i++) {
      actual.push(isMatching(nestedRule, current));
      actual.push(isMatching(nestedRule, legacy));
      actual.push(
        isMatching(nestedRule, { groups: [[[{ label: 'a', note: {} }]]] })
      );
    }

    for (let i = 0; i < actual.length; i++) {
      expect(actual[i]).toBe(expected[i % expected.length]);
    }
  });
});
