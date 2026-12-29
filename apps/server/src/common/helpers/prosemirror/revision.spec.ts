import { getProsemirrorRevision } from './revision';

describe('getProsemirrorRevision', () => {
  it('ignores key order but not content or node order', () => {
    const revision = getProsemirrorRevision({
      type: 'doc',
      content: [{ type: 'a', attrs: { x: 1, y: null } }, { type: 'b' }],
    });

    expect(
      getProsemirrorRevision({
        content: [{ attrs: { y: null, x: 1 }, type: 'a' }, { type: 'b' }],
        type: 'doc',
      }),
    ).toBe(revision);
    expect(
      getProsemirrorRevision({
        type: 'doc',
        content: [{ type: 'b' }, { type: 'a', attrs: { x: 1, y: null } }],
      }),
    ).not.toBe(revision);
  });
});
