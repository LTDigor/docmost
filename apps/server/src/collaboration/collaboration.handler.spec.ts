import * as Y from 'yjs';
import { TiptapTransformer } from '@hocuspocus/transformer';
import { getProsemirrorRevision } from '../common/helpers/prosemirror/revision';
import { CollaborationHandler } from './collaboration.handler';
import { tiptapExtensions } from './collaboration.util';

const paragraph = (text: string) => ({
  type: 'paragraph',
  content: [{ type: 'text', text }],
});
const mention = {
  type: 'mention',
  attrs: {
    id: 'm-1',
    label: '8. Outbox',
    entityType: 'page',
    entityId: '019e87d0-cb5a-7748-be0f-86d9f430fa6a',
    slugId: 'Do9lsrPqkK',
    creatorId: 'user-1',
    anchorId: null,
  },
};
const page = {
  type: 'doc',
  content: [
    { type: 'paragraph', content: [mention] },
    {
      type: 'details',
      attrs: { open: false },
      content: [
        {
          type: 'detailsSummary',
          content: [{ type: 'text', text: 'Код' }],
        },
        { type: 'detailsContent', content: [paragraph('inside')] },
      ],
    },
  ],
};

describe('CollaborationHandler updatePageContent', () => {
  let doc: Y.Doc;
  let update: (payload: any) => Promise<{ applied: boolean }>;
  const read = () => TiptapTransformer.fromYdoc(doc, 'default');

  beforeEach(() => {
    doc = TiptapTransformer.toYdoc(page, 'default', tiptapExtensions);
    const hocuspocus = {
      openDirectConnection: jest.fn().mockResolvedValue({
        transact: async (fn: any) => doc.transact(() => fn(doc)),
        disconnect: jest.fn(),
      }),
    };
    const handlers = new CollaborationHandler().getHandlers(hocuspocus as any);
    update = (payload) => handlers.updatePageContent('page.1', payload);
  });

  it('keeps mentions and toggles when a read document is written back', async () => {
    const before = read();
    const edited = structuredClone(before);
    edited.content.splice(1, 0, paragraph('new line'));

    const result = await update({
      prosemirrorJson: edited,
      operation: 'replace',
      expectedRevision: getProsemirrorRevision(before),
    });

    expect(result).toEqual({ applied: true });
    const after = read();
    expect(after.content).toHaveLength(3);
    expect(after.content[0]).toEqual(before.content[0]);
    expect(after.content[0].content[0].attrs.slugId).toBe('Do9lsrPqkK');
    expect(after.content[2]).toEqual(before.content[1]);
  });

  it.each(['replace', 'append', 'prepend'])(
    'does not %s when the live document has changed',
    async (operation) => {
      const expectedRevision = getProsemirrorRevision(read());
      await update({
        prosemirrorJson: { type: 'doc', content: [paragraph('live edit')] },
        operation: 'append',
      });
      const live = read();

      const result = await update({
        prosemirrorJson: page,
        operation,
        expectedRevision,
      });

      expect(result).toEqual({ applied: false });
      expect(read()).toEqual(live);
    },
  );
});
