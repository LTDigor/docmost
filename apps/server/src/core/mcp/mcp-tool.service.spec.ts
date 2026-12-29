jest.mock(
  'src/collaboration/collaboration.util',
  () => ({
    jsonToNode: jest.fn(),
    jsonToMarkdown: jest.fn(),
  }),
  { virtual: true },
);
jest.mock('../page/services/page.service', () => ({
  PageService: class PageService {},
}));

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { AuditEvent } from '../../common/events/audit-events';
import { McpTextSerializer } from './mcp-text-serializer';
import { McpToolService } from './mcp-tool.service';

describe('McpToolService', () => {
  const context = {
    workspace: { id: 'workspace-1', name: 'OfferCore' },
    user: { id: 'user-1', name: 'Anna' },
    token: {
      id: 'token-1',
      name: 'Job agent',
      allowedSpaceIds: ['space-1'],
    },
    ipAddress: '127.0.0.1',
  } as any;

  function makeService(overrides: Record<string, any> = {}) {
    const searchService = {
      searchPage: jest.fn().mockResolvedValue({
        items: [
          {
            id: 'page-1',
            slugId: 'abc123',
            title: 'Employment guide',
            parentPageId: 'parent-1',
            highlight: '<b>Interview</b> steps',
            updatedAt: '2026-07-01T00:00:00.000Z',
            space: { id: 'space-1', name: 'HR', slug: 'hr' },
          },
          {
            id: 'page-2',
            slugId: 'def456',
            title: 'Hidden guide',
            highlight: 'Hidden',
            updatedAt: '2026-07-02T00:00:00.000Z',
            space: { id: 'space-2', name: 'Private', slug: 'private' },
          },
        ],
      }),
    };
    const pageRepo = {
      findById: jest.fn().mockImplementation((pageId: string) => {
        if (pageId === 'parent-1') {
          return Promise.resolve({
            id: 'parent-1',
            title: 'Hiring',
            slugId: 'hiring',
            spaceId: 'space-1',
            workspaceId: 'workspace-1',
            deletedAt: null,
            updatedAt: '2026-06-30T00:00:00.000Z',
            space: { id: 'space-1', name: 'HR', slug: 'hr' },
          });
        }

        return Promise.resolve({
          id: 'page-1',
          title: 'Employment guide',
          slugId: 'abc123',
          parentPageId: 'parent-1',
          spaceId: 'space-1',
          workspaceId: 'workspace-1',
          deletedAt: null,
          updatedAt: '2026-07-01T00:00:00.000Z',
          content:
            '## Steps\n\n- Prepare CV\n\n## Interview\n\nAsk focused questions.',
          space: { id: 'space-1', name: 'HR', slug: 'hr' },
        });
      }),
    };
    const pageAccessService = {
      validateCanView: jest.fn().mockResolvedValue(undefined),
      validateCanEdit: jest.fn().mockResolvedValue({ hasRestriction: false }),
    };
    const spaceAbility = {
      createForUser: jest.fn().mockResolvedValue({ cannot: () => false }),
    };
    const pageService = {
      create: jest.fn().mockResolvedValue({ id: 'new-page' }),
      update: jest.fn().mockResolvedValue({ id: 'page-1' }),
      updatePageContent: jest.fn().mockResolvedValue(undefined),
      movePage: jest.fn().mockResolvedValue(undefined),
      nextPagePosition: jest.fn().mockResolvedValue('a9end'),
      getPositionNextTo: jest.fn().mockResolvedValue('a5mid'),
      getPageBreadCrumbs: jest.fn().mockResolvedValue([{ id: 'parent-1' }]),
      getContentWithRevision: jest.fn().mockReturnValue({
        content: { type: 'doc', content: [{ type: 'mention' }] },
        revision: 'rev-1',
      }),
      removePage: jest.fn().mockResolvedValue(undefined),
      getSidebarPages: jest.fn().mockResolvedValue({
        items: [
          {
            id: 'child-1',
            slugId: 'child123',
            title: 'Child',
            parentPageId: null,
            hasChildren: false,
            updatedAt: '2026-07-01T00:00:00.000Z',
          },
        ],
      }),
    };
    const spaceMemberRepo = {
      getUserSpaceIds: jest.fn().mockResolvedValue(['space-1']),
      getUserSpaces: jest.fn().mockResolvedValue({
        items: [
          { id: 'space-1', name: 'HR', slug: 'hr' },
          { id: 'space-2', name: 'Private', slug: 'private' },
        ],
      }),
    };
    const spaceRepo = {
      findById: jest
        .fn()
        .mockResolvedValue({ id: 'space-1', name: 'HR', slug: 'hr' }),
    };
    const auditService = {
      log: jest.fn().mockResolvedValue(undefined),
    };
    const environmentService = {
      getAppUrl: () => 'https://docmost.offercore.ru',
      getMcpMaxSearchResults: () => 10,
      getMcpMaxPageChars: () => 80_000,
    };
    const serializer = new McpTextSerializer(environmentService as never);

    const service = new McpToolService(
      overrides.searchService ?? (searchService as never),
      overrides.pageRepo ?? (pageRepo as never),
      overrides.pageAccessService ?? (pageAccessService as never),
      overrides.pageService ?? (pageService as never),
      overrides.spaceMemberRepo ?? (spaceMemberRepo as never),
      overrides.spaceRepo ?? (spaceRepo as never),
      serializer,
      overrides.auditService ?? (auditService as never),
      overrides.environmentService ?? (environmentService as never),
      overrides.spaceAbility ?? (spaceAbility as never),
    );

    return {
      service,
      searchService,
      pageRepo,
      pageAccessService,
      pageService,
      spaceMemberRepo,
      auditService,
    };
  }

  function textOf(result: any): string {
    return result.content[0].text;
  }

  it('searches visible pages with normalized query, source metadata, and token space scope', async () => {
    const { service, searchService, auditService } = makeService();

    const result = await service.searchPages(
      { query: '  interview   steps  ', limit: 10 },
      context,
    );

    expect(searchService.searchPage).toHaveBeenCalledWith(
      expect.objectContaining({ query: 'interview steps' }),
      expect.anything(),
    );
    expect(result.structuredContent.items).toEqual([
      expect.objectContaining({
        pageId: 'page-1',
        parentPageId: 'parent-1',
        parentTitle: 'Hiring',
        breadcrumbs: ['HR', 'Hiring', 'Employment guide'],
        excerpt: 'Interview steps',
        sourceUrl: 'https://docmost.offercore.ru/s/hr/p/abc123',
      }),
    ]);
    expect(textOf(result)).toContain('Employment guide');
    expect(textOf(result)).not.toContain('<b>');
    expect(auditService.log).toHaveBeenCalledWith(
      expect.objectContaining({
        event: AuditEvent.MCP_SEARCH,
        metadata: expect.objectContaining({ resultCount: 1 }),
      }),
    );
  });

  it('builds a compact relevant context bundle from visible search results', async () => {
    const { service, pageRepo, pageAccessService, auditService } =
      makeService();

    const result = await service.getRelevantContext(
      { query: 'interview', limit: 3, maxChars: 2000 },
      context,
    );

    expect(pageRepo.findById).toHaveBeenCalledWith('page-1', {
      includeContent: true,
      includeSpace: true,
    });
    expect(pageAccessService.validateCanView).toHaveBeenCalled();
    expect(textOf(result)).toContain('Relevant Docmost context for: interview');
    expect(textOf(result)).toContain('## Employment guide');
    expect(textOf(result)).toContain(
      'Breadcrumbs: HR > Hiring > Employment guide',
    );
    expect(textOf(result)).toContain('Ask focused questions.');
    expect(result.structuredContent.items).toEqual([
      expect.objectContaining({
        pageId: 'page-1',
        title: 'Employment guide',
        breadcrumbs: ['HR', 'Hiring', 'Employment guide'],
        content: expect.stringContaining('Prepare CV'),
      }),
    ]);
    expect(auditService.log).toHaveBeenCalledWith(
      expect.objectContaining({
        event: AuditEvent.MCP_CONTEXT_READ,
        metadata: expect.objectContaining({
          tool: 'get_relevant_context',
          sourcePageCount: 1,
        }),
      }),
    );
  });

  it('reads pages as clean markdown with source URL after access validation', async () => {
    const { service, pageAccessService, auditService } = makeService();

    const result = await service.getPage({ pageId: 'page-1' }, context);

    expect(pageAccessService.validateCanView).toHaveBeenCalled();
    expect(textOf(result)).toContain('# Employment guide');
    expect(textOf(result)).toContain(
      'Source: https://docmost.offercore.ru/s/hr/p/abc123',
    );
    expect(textOf(result)).toContain('- Prepare CV');
    expect(JSON.stringify(result.structuredContent)).not.toContain('"type"');
    expect(auditService.log).toHaveBeenCalledWith(
      expect.objectContaining({
        event: AuditEvent.MCP_PAGE_READ,
        resourceId: 'page-1',
      }),
    );
  });

  it('reads pages as parseable json with a revision', async () => {
    const { service, pageRepo } = makeService();

    const result = await service.getPage(
      { pageId: 'page-1', format: 'json' },
      context,
    );

    expect(pageRepo.findById).toHaveBeenCalledWith('page-1', {
      includeContent: true,
      includeSpace: true,
      includeYdoc: true,
    });
    expect(JSON.parse(textOf(result))).toEqual(
      expect.objectContaining({
        pageId: 'page-1',
        revision: 'rev-1',
        content: { type: 'doc', content: [{ type: 'mention' }] },
      }),
    );
  });

  it('refuses to cut an oversized json document', async () => {
    const { service, auditService } = makeService({
      environmentService: {
        getAppUrl: () => 'https://docmost.offercore.ru',
        getMcpMaxPageChars: () => 10,
      },
    });

    await expect(
      service.getPage({ pageId: 'page-1', format: 'json' }, context),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(auditService.log).not.toHaveBeenCalled();
  });

  it('rejects pages outside token space scope before returning content', async () => {
    const pageRepo = {
      findById: jest.fn().mockResolvedValue({
        id: 'page-2',
        title: 'Hidden',
        slugId: 'hidden',
        spaceId: 'space-2',
        workspaceId: 'workspace-1',
        deletedAt: null,
        content: 'secret',
      }),
    };
    const { service, pageAccessService } = makeService({ pageRepo });

    await expect(
      service.getPage({ pageId: 'page-2' }, context),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(pageAccessService.validateCanView).not.toHaveBeenCalled();
  });

  it('lists only spaces allowed by token scope', async () => {
    const { service } = makeService();

    const result = await service.listSpaces(context);

    expect(result.structuredContent.items).toEqual([
      { id: 'space-1', name: 'HR', slug: 'hr' },
    ]);
  });

  it('lists child pages with source URLs and rejects empty selectors', async () => {
    const { service, pageService } = makeService();

    await expect(service.listChildPages({}, context)).rejects.toBeInstanceOf(
      BadRequestException,
    );

    const result = await service.listChildPages(
      { spaceId: 'space-1' },
      context,
    );

    expect(pageService.getSidebarPages).toHaveBeenCalledWith(
      'space-1',
      { limit: 10 },
      undefined,
      'user-1',
      false,
    );
    expect(result.structuredContent.items[0]).toEqual(
      expect.objectContaining({
        pageId: 'child-1',
        sourceUrl: 'https://docmost.offercore.ru/s/hr/p/child123',
      }),
    );
  });

  it('does not expose internal token id in MCP context output', () => {
    const { service } = makeService();

    const result = service.getContext(context);

    expect(result.structuredContent.token).toEqual({
      name: 'Job agent',
      allowedSpaceIds: ['space-1'],
      canWrite: false,
    });
    expect(JSON.stringify(result.structuredContent)).not.toContain('token-1');
  });

  it('resolves a slug id to the page UUID when listing child pages', async () => {
    const { service, pageService } = makeService();

    await service.listChildPages({ pageId: 'abc123' }, context);

    expect(pageService.getSidebarPages).toHaveBeenCalledWith(
      'space-1',
      { limit: 10 },
      'page-1',
      'user-1',
      false,
    );
  });

  describe('write tools', () => {
    const writeContext = {
      ...context,
      user: { ...context.user, role: 'admin' },
      token: { ...context.token, canWrite: true },
    } as any;

    it.each([
      ['a read-only token', { ...writeContext, token: context.token }],
      [
        'a write token whose owner is no longer an admin',
        { ...writeContext, user: { ...context.user, role: 'member' } },
      ],
    ])('rejects every write with %s', async (_name, ctx) => {
      const { service, pageService } = makeService();

      await expect(
        service.createPage({ title: 'New', spaceId: 'space-1' }, ctx),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        service.updatePage({ pageId: 'page-1', title: 'New' }, ctx),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        service.deletePage({ pageId: 'page-1' }, ctx),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        service.movePage({ pageId: 'page-1', afterPageId: 'parent-1' }, ctx),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(pageService.movePage).not.toHaveBeenCalled();
      expect(pageService.create).not.toHaveBeenCalled();
      expect(pageService.update).not.toHaveBeenCalled();
      expect(pageService.removePage).not.toHaveBeenCalled();
    });

    it('creates a markdown page under a parent and audits it', async () => {
      const { service, pageService, pageAccessService, auditService } =
        makeService();

      const result = await service.createPage(
        { title: '[WIP] New', parentPageId: 'hiring', content: '# Hi' },
        writeContext,
      );

      expect(pageAccessService.validateCanEdit).toHaveBeenCalled();
      expect(pageService.create).toHaveBeenCalledWith('user-1', 'workspace-1', {
        title: '[WIP] New',
        icon: undefined,
        parentPageId: 'page-1',
        spaceId: 'space-1',
        content: '# Hi',
        format: 'markdown',
      });
      expect(auditService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          event: AuditEvent.MCP_PAGE_CREATED,
          resourceType: 'page',
        }),
      );
      expect(textOf(result)).toContain('https://docmost.offercore.ru/s/hr/p/');
    });

    it('checks the space permission when creating a root page', async () => {
      const spaceAbility = {
        createForUser: jest.fn().mockResolvedValue({ cannot: () => true }),
      };
      const { service, pageService } = makeService({ spaceAbility });

      await expect(
        service.createPage({ title: 'New', spaceId: 'space-1' }, writeContext),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        service.createPage({ title: 'New' }, writeContext),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(pageService.create).not.toHaveBeenCalled();
    });

    it('requires an operation for content and passes parsed json', async () => {
      const { service, pageService } = makeService();
      const doc = { type: 'doc', content: [] };

      await expect(
        service.updatePage({ pageId: 'page-1' }, writeContext),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.updatePage({ pageId: 'page-1', content: 'x' }, writeContext),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.updatePage(
          {
            pageId: 'page-1',
            content: 'not json',
            format: 'json',
            operation: 'replace',
          },
          writeContext,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(pageService.update).not.toHaveBeenCalled();

      await service.updatePage(
        {
          pageId: 'page-1',
          content: JSON.stringify(doc),
          format: 'json',
          operation: 'replace',
        },
        writeContext,
      );
      expect(pageService.update).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'page-1' }),
        expect.objectContaining({
          content: doc,
          format: 'json',
          operation: 'replace',
        }),
        writeContext.user,
      );
    });

    it('checks the revision before touching the title', async () => {
      const { service, pageService, pageRepo } = makeService();
      const stored = {
        id: 'page-1',
        spaceId: 'space-1',
        workspaceId: 'workspace-1',
        contributorIds: [],
      };
      const afterWrite = { ...stored, contributorIds: ['creator'] };
      pageRepo.findById
        .mockResolvedValueOnce(stored)
        .mockResolvedValueOnce(afterWrite);
      const input = {
        pageId: 'page-1',
        title: 'New',
        content: '{"type":"doc","content":[]}',
        format: 'json' as const,
        operation: 'replace' as const,
        revision: 'rev-1',
      };

      await service.updatePage(input, writeContext);
      expect(pageService.updatePageContent).toHaveBeenCalledWith(
        'page-1',
        { type: 'doc', content: [] },
        'replace',
        'json',
        writeContext.user,
        'rev-1',
      );
      // The stored contributors must not be overwritten with the old list.
      expect(pageService.update.mock.calls[0][0]).toBe(afterWrite);
      // The content is already written, so it is not sent a second time.
      expect(pageService.update.mock.calls[0][1]).toEqual({
        pageId: 'page-1',
        title: 'New',
        icon: undefined,
      });

      pageService.update.mockClear();
      pageService.updatePageContent.mockRejectedValue(new ConflictException());
      await expect(
        service.updatePage(input, writeContext),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(pageService.update).not.toHaveBeenCalled();
    });

    describe('move_page', () => {
      const pages: Record<string, any> = {
        moved: { id: 'moved', parentPageId: 'root' },
        sibling: { id: 'sibling', parentPageId: 'root' },
        child: { id: 'child', parentPageId: 'moved' },
        other: { id: 'other', parentPageId: 'section' },
        section: { id: 'section', parentPageId: null },
        root: { id: 'root', parentPageId: null },
        foreign: { id: 'foreign', parentPageId: null, spaceId: 'space-3' },
      };
      const moveContext = {
        ...writeContext,
        token: { ...writeContext.token, allowedSpaceIds: [] },
      };

      function makeMoveService(overrides: Record<string, any> = {}) {
        return makeService({
          pageRepo: {
            findById: jest.fn().mockImplementation((id: string) =>
              Promise.resolve({
                spaceId: 'space-1',
                workspaceId: 'workspace-1',
                deletedAt: null,
                title: id,
                slugId: id,
                space: { slug: 'hr' },
                ...pages[id],
              }),
            ),
          },
          ...overrides,
        });
      }

      it.each([
        ['afterPageId', 'after'],
        ['beforePageId', 'before'],
      ])('places a page by %s on the same level', async (key, side) => {
        const { service, pageService, auditService } = makeMoveService();

        await service.movePage(
          { pageId: 'moved', [key]: 'sibling' },
          moveContext,
        );

        expect(pageService.getPositionNextTo).toHaveBeenCalledWith(
          expect.objectContaining({ id: 'sibling' }),
          side,
          'moved',
        );
        expect(pageService.movePage).toHaveBeenCalledWith(
          { pageId: 'moved', position: 'a5mid', parentPageId: 'root' },
          expect.objectContaining({ id: 'moved' }),
        );
        expect(auditService.log).toHaveBeenCalledWith(
          expect.objectContaining({ event: AuditEvent.MCP_PAGE_MOVED }),
        );
      });

      it('places a page last under a new parent or at the space root', async () => {
        const { service, pageService } = makeMoveService();

        await service.movePage(
          { pageId: 'moved', parentPageId: 'section' },
          moveContext,
        );
        expect(pageService.nextPagePosition).toHaveBeenCalledWith(
          'space-1',
          'section',
        );
        expect(pageService.movePage).toHaveBeenLastCalledWith(
          { pageId: 'moved', position: 'a9end', parentPageId: 'section' },
          expect.anything(),
        );

        await service.movePage(
          { pageId: 'moved', afterPageId: 'section' },
          moveContext,
        );
        expect(pageService.movePage).toHaveBeenLastCalledWith(
          { pageId: 'moved', position: 'a5mid', parentPageId: null },
          expect.anything(),
        );
      });

      it.each([
        ['no target', {}],
        ['two targets', { afterPageId: 'sibling', parentPageId: 'section' }],
        ['itself', { afterPageId: 'moved' }],
        ['another space', { afterPageId: 'foreign' }],
        ['its own child', { parentPageId: 'child' }],
        ['its own children level', { afterPageId: 'child' }],
      ])('rejects a move to %s', async (_name, target) => {
        const { service, pageService } = makeMoveService();
        pageService.getPageBreadCrumbs.mockResolvedValue([
          { id: 'moved' },
          { id: 'child' },
        ]);

        await expect(
          service.movePage({ pageId: 'moved', ...target }, moveContext),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(pageService.movePage).not.toHaveBeenCalled();
      });

      it('needs edit rights on the new parent and in the space', async () => {
        const noParent = makeMoveService({
          pageAccessService: {
            validateCanView: jest.fn().mockResolvedValue(undefined),
            validateCanEdit: jest
              .fn()
              .mockImplementation((page: any) =>
                page.id === 'section'
                  ? Promise.reject(new ForbiddenException())
                  : Promise.resolve({ hasRestriction: false }),
              ),
          },
        });
        const noSpace = makeMoveService({
          spaceAbility: {
            createForUser: jest.fn().mockResolvedValue({ cannot: () => true }),
          },
        });

        for (const { service, pageService } of [noParent, noSpace]) {
          await expect(
            service.movePage(
              { pageId: 'moved', afterPageId: 'other' },
              moveContext,
            ),
          ).rejects.toBeInstanceOf(ForbiddenException);
          expect(pageService.movePage).not.toHaveBeenCalled();
        }
      });
    });

    it('moves a page to trash by its UUID', async () => {
      const { service, pageService, auditService } = makeService();

      await service.deletePage({ pageId: 'abc123' }, writeContext);

      expect(pageService.removePage).toHaveBeenCalledWith(
        'page-1',
        'user-1',
        'workspace-1',
      );
      expect(auditService.log).toHaveBeenCalledWith(
        expect.objectContaining({ event: AuditEvent.MCP_PAGE_TRASHED }),
      );
    });

    it('does not write outside the token space scope or without edit rights', async () => {
      const outside = {
        ...writeContext,
        token: { ...writeContext.token, allowedSpaceIds: ['space-9'] },
      };
      const { service, pageService } = makeService();
      await expect(
        service.deletePage({ pageId: 'page-1' }, outside),
      ).rejects.toBeInstanceOf(ForbiddenException);

      const denied = makeService({
        pageAccessService: {
          validateCanEdit: jest
            .fn()
            .mockRejectedValue(new ForbiddenException()),
        },
      });
      await expect(
        denied.service.updatePage(
          { pageId: 'page-1', title: 'x' },
          writeContext,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(pageService.removePage).not.toHaveBeenCalled();
      expect(denied.pageService.update).not.toHaveBeenCalled();
    });
  });
});
