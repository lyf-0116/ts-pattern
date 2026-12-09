import { match, P, isMatching, NonExhaustiveError } from '../src';

/**
 * Acceptance suite for the backend-driven field-config dispatcher.
 *
 * The field schema is distributed by the backend and the frontend dispatches
 * each config to a renderer by shape: `input`, `number`, `select` and
 * `group`. A group carries a column of sub-fields shaped as:
 *
 *   [ fixed head field, ...a variable number of middle fields, trailing note? ]
 *
 * The trailing note (`说明`) is absent in old configs, and some legacy configs
 * explicitly write `null` for it. The matcher must therefore:
 *
 *  1. enter the group branch when the trailing note slot is missing;
 *  2. count a missing / explicit-empty slot as an empty value;
 *  3. match the group when the variable middle segment is empty;
 * while keeping partial object matching (extra keys still match), the
 * `NonExhaustiveError` contract and strict rejection of unrelated shapes.
 */

type RendererName = 'input' | 'number' | 'select' | 'group' | 'fallback';

interface RenderedField {
  renderer: RendererName;
  key: string;
  note: string | null;
  childCount: number;
  raw?: unknown;
}

const middleFieldPattern = {
  kind: P.union('input', 'number', 'select'),
  key: P.string,
} as const;

// The group pattern: one fixed head, a variadic middle, and an optional
// trailing description/note slot. The named selections let the renderer read
// the note without touching possibly-missing positions directly.
const groupPattern = {
  kind: 'group',
  key: P.string,
  title: P.string,
  fields: [
    { kind: 'input', key: P.select('headKey', P.string), label: P.string },
    ...P.array(middleFieldPattern),
    P.optional(
      P.select('description', {
        kind: 'description',
        text: P.select('descriptionText', P.string),
      })
    ),
  ],
} as const;

function renderField(config: any): RenderedField {
  return match(config)
    .with(
      { kind: 'input', key: P.select('key', P.string), label: P.string },
      (selection) => ({
        renderer: 'input' as const,
        key: selection.key,
        note: null,
        childCount: 0,
      })
    )
    .with({ kind: 'number', key: P.select('key', P.string) }, (selection) => ({
      renderer: 'number' as const,
      key: selection.key,
      note: null,
      childCount: 0,
    }))
    .with({ kind: 'select', key: P.select('key', P.string) }, (selection) => ({
      renderer: 'select' as const,
      key: selection.key,
      note: null,
      childCount: 0,
    }))
    .with(groupPattern as any, (selection: any, value: any) => ({
      renderer: 'group' as const,
      key: selection.headKey ?? value.key,
      note:
        typeof selection.descriptionText === 'string'
          ? selection.descriptionText
          : null,
      childCount: Array.isArray(value.fields) ? value.fields.length : 0,
    }))
    .otherwise((raw: any) => ({
      renderer: 'fallback' as const,
      key: typeof raw?.key === 'string' ? raw.key : 'unknown',
      note: null,
      childCount: 0,
      raw,
    }));
}

// Deterministic PRNG so the 2000-config corpus is reproducible.
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const inputConfig = (key: string, label: string = key) => ({
  kind: 'input',
  key,
  label,
});
const numberConfig = (key: string) => ({
  kind: 'number',
  key,
  min: 0,
  max: 99,
});
const selectConfig = (key: string) => ({
  kind: 'select',
  key,
  options: [
    { value: 'a', label: 'A' },
    { value: 'b', label: 'B' },
  ],
});
const descriptionConfig = (text: string) => ({ kind: 'description', text });

type NoteShape = 'absent' | 'null' | 'text';

function buildGroup(
  id: number,
  middleCount: number,
  noteShape: NoteShape,
  extraKeys = false
) {
  const fields: any[] = [inputConfig(`head_${id}`, 'Head')];
  for (let i = 0; i < middleCount; i++) {
    const pick = (id + i) % 3;
    if (pick === 0) fields.push(inputConfig(`in_${id}_${i}`));
    else if (pick === 1) fields.push(numberConfig(`num_${id}_${i}`));
    else fields.push(selectConfig(`sel_${id}_${i}`));
  }
  if (noteShape === 'null') fields.push(null);
  else if (noteShape === 'text') fields.push(descriptionConfig(`note_${id}`));

  const group: any = {
    kind: 'group',
    key: `group_${id}`,
    title: `Group ${id}`,
    fields,
  };
  if (extraKeys) {
    group.version = id % 7;
    group.meta = { inherited: false, index: id };
  }
  return group;
}

describe('field config group dispatch', () => {
  it('enters the group branch for every combination of empty middle and missing/null note', () => {
    for (const middleCount of [0, 1, 2, 5]) {
      const shapes: NoteShape[] = ['absent', 'null', 'text'];
      shapes.forEach((noteShape, shapeIndex) => {
        const id = 1000 + middleCount * 10 + shapeIndex;
        const config = buildGroup(id, middleCount, noteShape);
        const rendered = renderField(config);
        expect(rendered.renderer).toBe('group');
        expect(rendered.note).toBe(noteShape === 'text' ? `note_${id}` : null);
        expect(rendered.key).toBe(`head_${config.key.split('_')[1]}`);
        expect(JSON.stringify(rendered)).not.toContain('undefined');
      });
    }

    // The three headline cases together, explicitly.
    expect(isMatching(groupPattern as any, buildGroup(1, 0, 'absent'))).toBe(
      true
    );
    expect(isMatching(groupPattern as any, buildGroup(2, 0, 'null'))).toBe(
      true
    );
    expect(isMatching(groupPattern as any, buildGroup(3, 0, 'text'))).toBe(
      true
    );
    expect(isMatching(groupPattern as any, buildGroup(4, 3, 'absent'))).toBe(
      true
    );
  });

  it('routes all 2000 generated legacy/current configs to the right renderer without undefined', () => {
    const rng = mulberry32(0xc0ffee);
    const corpus: Array<{ config: any; expected: RendererName }> = [];

    const noteShapes: NoteShape[] = ['absent', 'null', 'text'];

    for (let i = 0; i < 2000; i++) {
      const roll = rng();
      if (roll < 0.22) {
        corpus.push({ config: inputConfig(`f_${i}`), expected: 'input' });
      } else if (roll < 0.44) {
        corpus.push({ config: numberConfig(`f_${i}`), expected: 'number' });
      } else if (roll < 0.66) {
        corpus.push({ config: selectConfig(`f_${i}`), expected: 'select' });
      } else {
        const middleCount = Math.floor(rng() * 5); // 0..4, empty middle common
        const noteShape = noteShapes[Math.floor(rng() * noteShapes.length)];
        corpus.push({
          config: buildGroup(i, middleCount, noteShape, rng() < 0.3),
          expected: 'group',
        });
      }
    }

    expect(corpus).toHaveLength(2000);

    const failures: string[] = [];
    let groupCount = 0;
    let emptyMiddleGroups = 0;
    let nullNoteGroups = 0;

    for (const [index, entry] of corpus.entries()) {
      const rendered = renderField(entry.config);
      if (entry.expected === 'group') {
        groupCount++;
        if (
          Array.isArray(entry.config.fields) &&
          entry.config.fields.length <= 1
        )
          emptyMiddleGroups++;
        if (entry.config.fields?.[entry.config.fields.length - 1] === null)
          nullNoteGroups++;
      }
      if (rendered.renderer !== entry.expected) {
        failures.push(
          `#${index} expected ${entry.expected} got ${
            rendered.renderer
          }: ${JSON.stringify(entry.config).slice(0, 300)}`
        );
      }
      const serialized = JSON.stringify(rendered);
      if (serialized.includes('undefined')) {
        failures.push(
          `#${index} rendered output contains undefined: ${serialized.slice(
            0,
            300
          )}`
        );
      }
    }

    // The corpus must actually exercise the required edge shapes.
    expect(groupCount).toBeGreaterThan(400);
    expect(emptyMiddleGroups).toBeGreaterThanOrEqual(30);
    expect(nullNoteGroups).toBeGreaterThan(50);

    expect(failures).toEqual([]);
  });

  it('keeps partial object matching: extra keys still count as a match', () => {
    expect(
      isMatching(
        { kind: 'input', key: P.string },
        {
          kind: 'input',
          key: 'x',
          label: 'X',
          extra: { anything: true },
          version: 9,
        }
      )
    ).toBe(true);

    expect(
      isMatching(groupPattern as any, buildGroup(7, 2, 'text', true))
    ).toBe(true);

    // The classic behavior is untouched.
    expect(isMatching({ a: 1 }, { a: 1, b: 2 })).toBe(true);
    expect(isMatching({ a: P.number }, { a: 1, b: 'x', c: [1] })).toBe(true);
  });

  const malformedCases: Array<[string, any]> = [
    ['wrong discriminant', { kind: 'unknown', key: 'x' }],
    [
      'group fields not an array',
      { kind: 'group', key: 'g', title: 'G', fields: 'nope' },
    ],
    [
      'group missing fixed head',
      { kind: 'group', key: 'g', title: 'G', fields: [] },
    ],
    [
      'head wrong kind',
      {
        kind: 'group',
        key: 'g',
        title: 'G',
        fields: [descriptionConfig('not a head')],
      },
    ],
    [
      'bad middle item',
      {
        kind: 'group',
        key: 'g',
        title: 'G',
        fields: [inputConfig('h'), { kind: 'mystery' }],
      },
    ],
    [
      'non-object middle item',
      { kind: 'group', key: 'g', title: 'G', fields: [inputConfig('h'), 42] },
    ],
    [
      'description wrong text type',
      {
        kind: 'group',
        key: 'g',
        title: 'G',
        fields: [inputConfig('h'), { kind: 'description', text: 123 }],
      },
    ],
    [
      'description wrong shape',
      {
        kind: 'group',
        key: 'g',
        title: 'G',
        fields: [inputConfig('h'), { kind: 'note', text: 'x' }],
      },
    ],
    ['input missing label', { kind: 'input', key: 'x' }],
  ];

  it.each(malformedCases)(
    'does not loosen the fallback for malformed config: %s',
    (_name, config) => {
      expect(renderField(config).renderer).toBe('fallback');
    }
  );

  it('keeps the NonExhaustiveError type and message contract', () => {
    const input = { type: 'video', id: 1 };
    let caught: unknown;
    try {
      const expression: any = match(input)
        .with({ type: 'article' }, () => 'article')
        .with({ type: 'image' }, () => 'image');
      expression.run();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(NonExhaustiveError);
    expect((caught as NonExhaustiveError).message).toBe(
      'Pattern matching error: no pattern matches value {"type":"video","id":1}'
    );

    expect(() =>
      (match({ kind: 'nope' }) as any)
        .with({ kind: 'input' }, () => 'input')
        .run()
    ).toThrow(NonExhaustiveError);
  });

  it('distinguishes absent keys from explicit null for strict patterns', () => {
    // Strict primitive/null patterns keep their own semantics.
    expect(isMatching(null)(null)).toBe(true);
    expect(isMatching(null)(undefined)).toBe(false);
    expect(isMatching(undefined)(undefined)).toBe(true);
    expect(isMatching(undefined)(null)).toBe(false);
    expect(isMatching(P.nullish, null)).toBe(true);
    expect(isMatching(P.nullish, undefined)).toBe(true);

    // But an explicitly optional slot accepts both forms as empty.
    const optionalString = P.optional(P.string);
    expect(isMatching(optionalString, undefined)).toBe(true);
    expect(isMatching(optionalString, null)).toBe(true);
    expect(isMatching(optionalString, 'ok')).toBe(true);
    expect(isMatching(optionalString, 42)).toBe(false);
  });

  it('treats an optional group description key as empty when absent or null', () => {
    const objectKeyPattern = {
      kind: 'group',
      fields: [
        { kind: 'input', key: P.string, label: P.string },
        ...P.array({
          kind: P.union('input', 'number', 'select'),
          key: P.string,
        }),
      ],
      description: P.optional(P.string),
    };
    const head = { kind: 'input', key: 'head', label: 'Head' };

    expect(
      isMatching(objectKeyPattern as any, { kind: 'group', fields: [head] })
    ).toBe(true);
    expect(
      isMatching(objectKeyPattern as any, {
        kind: 'group',
        fields: [head],
        description: null,
      })
    ).toBe(true);
    expect(
      isMatching(objectKeyPattern as any, {
        kind: 'group',
        fields: [head],
        description: 'the note',
      })
    ).toBe(true);
    expect(
      isMatching(objectKeyPattern as any, {
        kind: 'group',
        fields: [head],
        description: 42,
      })
    ).toBe(false);
  });

  it('keeps a required trailing tuple element strict', () => {
    const requiredTail: any = [P.number, ...P.array(P.string), P.string];
    expect(isMatching(requiredTail)([1])).toBe(false);
    expect(isMatching(requiredTail)([1, 'tail'])).toBe(true);
    expect(isMatching(requiredTail)([1, 'mid', 'tail'])).toBe(true);
    expect(isMatching(requiredTail)([1, 2, 'tail'])).toBe(false);
  });
});
