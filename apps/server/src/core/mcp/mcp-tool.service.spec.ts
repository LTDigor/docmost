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

import { BadRequestException, ForbiddenException } from '@nestjs/common';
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
