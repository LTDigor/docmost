jest.mock(
  'src/collaboration/collaboration.util',
  () => jest.requireActual('../../../collaboration/collaboration.util'),
  { virtual: true },
);
jest.mock('../../../collaboration/collaboration.gateway', () => ({
  CollaborationGateway: class CollaborationGateway {},
}));

import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from 'kysely';
import { createYdocFromJson } from '../../../common/helpers/prosemirror/utils';
import { PageService } from './page.service';

const doc = {
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hi' }] }],
};

function makeService(rows: any[] = [], handleYjsEvent = jest.fn()) {
  const queries: { sql: string; parameters: readonly unknown[] }[] = [];
  const db = new Kysely<any>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new DummyDriver(),
      createIntrospector: (instance) => new PostgresIntrospector(instance),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
    log: (event) => {
      queries.push(event.query);
    },
    plugins: [
      {
        transformQuery: ({ node }) => node,
        transformResult: async ({ result }) => ({ ...result, rows }),
      },
    ],
  });
  const service: PageService = Object.assign(
    Object.create(PageService.prototype),
    { db, collaborationGateway: { handleYjsEvent } },
  );
  return { service, queries, handleYjsEvent };
}

describe('PageService methods used by MCP', () => {
  describe('getPositionNextTo', () => {
    const sibling = {
      id: 'sibling',
      spaceId: 'space-1',
      parentPageId: null,
      position: 'a5',
    } as any;

    it.each([
      ['after', 'a6', '>', 'asc'],
      ['before', 'a4', '<', 'desc'],
    ] as const)(
      'returns a key %s the sibling and inside the neighbour',
      async (side, neighbour, operator, direction) => {
        const { service, queries } = makeService([{ position: neighbour }]);

        const key = await service.getPositionNextTo(sibling, side, 'moved');

        const [low, high] = ['a5', neighbour].sort();
        expect(key > low && key < high).toBe(true);
        const { sql, parameters } = queries[0];
        expect(sql).toContain(`position collate "C" ${operator} $`);
        expect(sql).toContain(`order by position collate "C" ${direction}`);
        expect(sql).toContain('is not distinct from');
        expect(sql).toContain('"id" != $');
        expect(parameters).toEqual(
          expect.arrayContaining(['space-1', 'moved', 'a5']),
        );
      },
    );

    it('works at both ends of the level', async () => {
      const { service } = makeService([]);

      expect(
        (await service.getPositionNextTo(sibling, 'after', 'moved')) > 'a5',
      ).toBe(true);
      expect(
        (await service.getPositionNextTo(sibling, 'before', 'moved')) < 'a5',
      ).toBe(true);
    });
  });

  it('gives the same revision with and without a stored Yjs state', () => {
    const { service } = makeService();

    const fromContent = service.getContentWithRevision({ content: doc } as any);
    const fromYdoc = service.getContentWithRevision({
      content: null,
      ydoc: createYdocFromJson(doc),
    } as any);

    expect(fromYdoc).toEqual(fromContent);
    expect(fromYdoc.content.content[0].content[0].text).toBe('hi');
  });

  it.each([
    ['a changed page', { applied: false }, ConflictException],
    ['an unchecked write', undefined, ServiceUnavailableException],
  ])('reports %s', async (_name, result, error) => {
    const { service, handleYjsEvent } = makeService(
      [],
      jest.fn().mockResolvedValue(result),
    );
    const write = (revision?: string) =>
      service.updatePageContent(
        'page-1',
        doc,
        'replace',
        'json',
        {} as any,
        revision,
      );

    await expect(write('rev-1')).rejects.toBeInstanceOf(error);
    expect(handleYjsEvent.mock.calls[0][2].expectedRevision).toBe('rev-1');
    await expect(write()).resolves.toBeUndefined();
  });
});
