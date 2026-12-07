import { match, P, NonExhaustiveError } from '../src';

describe('dispatch selection isolation and failure traces', () => {
  it('does not leak selections from a failed prefix into the next pattern candidate', () => {
    const input: any = {
      type: 'card',
      id: 'card-1',
      mode: 'video',
      accepted: 'accepted-value',
    };

    const result = match(input)
      .with(
        {
          type: 'card',
          id: P.select('id'),
          rejected: P.select('rejected'),
          mode: 'image',
        },
        {
          type: 'card',
          id: P.select('id'),
          accepted: P.select('accepted'),
          mode: 'video',
        },
        (selections) => selections
      )
      .run();

    expect(result).toEqual({ id: 'card-1', accepted: 'accepted-value' });
    expect(Object.prototype.hasOwnProperty.call(result, 'rejected')).toBe(
      false
    );
  });

  it('discards selections from a rejected P.union alternative', () => {
    const result = match<{ first: number; second: number }>({
      first: 1,
      second: 2,
    })
      .with(
        P.union(
          { first: P.select('rejected'), second: 0 },
          { first: 1, second: P.select('accepted') }
        ),
        (selections) => selections
      )
      .run();

    expect(result).toEqual({ rejected: undefined, accepted: 2 });
  });

  it('keeps a failed guarded branch bindings out of the next dispatch branch', () => {
    const guardCalls: boolean[] = [];
    const input = {
      type: 'detail' as const,
      id: 'card-1',
      detailId: 'detail-1',
      enabled: false,
      previewId: 'preview-2',
    };

    const result = match(input)
      .with(
        {
          type: 'detail',
          id: P.select('id'),
          detailId: P.select('detailId'),
        },
        (card) => {
          guardCalls.push(card.enabled);
          return card.enabled;
        },
        (selection) => ({ route: 'detail', selection })
      )
      .with(
        {
          type: 'detail',
          id: P.select('id'),
          previewId: P.select('previewId'),
        },
        (selection) => ({ route: 'preview', selection })
      )
      .run();

    expect(guardCalls).toEqual([false]);
    expect(result).toEqual({
      route: 'preview',
      selection: { id: 'card-1', previewId: 'preview-2' },
    });
    expect(result.selection).not.toHaveProperty('detailId');
  });

  it('ignores keys borrowed from the prototype chain', () => {
    const prototype = { borrowed: 'from-prototype' };
    const input = Object.create(prototype) as {
      type: 'detail';
      id: string;
      borrowed?: string;
    };
    input.type = 'detail';
    input.id = 'own-id';

    const detailHandler = jest.fn(() => 'detail');
    const ownDetailHandler = jest.fn((selection: { id: string }) => ({
      route: 'own-detail',
      id: selection.id,
    }));

    const result = match(input)
      .with(
        {
          type: 'detail',
          id: P.select('id'),
          borrowed: P.select('borrowed'),
        },
        detailHandler
      )
      .with({ type: 'detail', id: P.select('id') }, ownDetailHandler)
      .otherwise(() => ({ route: 'fallback' }));

    expect(detailHandler).not.toHaveBeenCalled();
    expect(ownDetailHandler).toHaveBeenCalledWith({ id: 'own-id' }, input);
    expect(result).toEqual({ route: 'own-detail', id: 'own-id' });
  });

  it('does not treat an inherited discriminant as an own pattern key', () => {
    const input = Object.create({ type: 'detail' }) as {
      type: 'detail';
      id: string;
    };
    input.id = 'own-id';

    const result = match(input)
      .with({ type: 'detail' }, () => 'detail')
      .otherwise(() => 'fallback');

    expect(result).toBe('fallback');
  });

  it('reports every attempted branch and the missing or mismatching keys', () => {
    const input: any = { type: 'video', id: 1 };
    let error: unknown;

    try {
      const expression: any = match(input)
        .with(
          { type: 'article', articleId: P.select('articleId') },
          () => 'article'
        )
        .with({ type: 'video', url: P.select('url') }, () => 'video')
        .with({ type: 'image', src: P.select('src') }, () => 'image');
      expression.exhaustive();
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(NonExhaustiveError);
    const exhaustiveError = error as NonExhaustiveError;

    expect(exhaustiveError.message).toBe(
      'Pattern matching error: no pattern matches value {"type":"video","id":1}'
    );
    expect(exhaustiveError.attempts).toHaveLength(3);
    expect(exhaustiveError.attempts[0].kind).toBe('with');
    expect(exhaustiveError.attempts[0].patternAttempts[0].mismatches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: ['type'], reason: 'value-mismatch' }),
      ])
    );
    expect(exhaustiveError.attempts[1].patternAttempts[0].mismatches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: ['url'],
          reason: 'missing-own-key',
        }),
      ])
    );

    const report = exhaustiveError.diagnosticReport;
    expect(report).toContain('Branch 1');
    expect(report).toContain('Branch 2');
    expect(report).toContain('Branch 3');
    expect(report).toContain('expected "article"');
    expect(report).toContain('url');
  });

  it('keeps a guard rejection in the exhaustive branch trace', () => {
    const input: any = { type: 'detail', enabled: false };
    let error: unknown;

    try {
      const expression: any = match(input).with(
        { type: 'detail' },
        (card: any) => card.enabled,
        () => 'detail'
      );
      expression.exhaustive();
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(NonExhaustiveError);
    const exhaustiveError = error as NonExhaustiveError;
    expect(exhaustiveError.attempts[0].rejectedBy).toBe('guard');
    expect(exhaustiveError.attempts[0].guard).toEqual({
      called: true,
      passed: false,
    });
    expect(exhaustiveError.diagnosticReport).toContain('guard rejected');
  });
});
