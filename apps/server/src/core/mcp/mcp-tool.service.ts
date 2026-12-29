import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { SearchService } from '../search/search.service';
import { PageRepo } from '@docmost/db/repos/page/page.repo';
import { PageAccessService } from '../page/page-access/page-access.service';
import { PageService } from '../page/services/page.service';
import { SpaceMemberRepo } from '@docmost/db/repos/space/space-member.repo';
import { SpaceRepo } from '@docmost/db/repos/space/space.repo';
import {
  AuditEvent,
  AuditEventType,
  AuditResource,
} from '../../common/events/audit-events';
import { Page } from '@docmost/db/types/entity.types';
import { EnvironmentService } from '../../integrations/environment/environment.service';
import SpaceAbilityFactory from '../casl/abilities/space-ability.factory';
import {
  SpaceCaslAction,
  SpaceCaslSubject,
} from '../casl/interfaces/space-ability.type';
import { ContentFormat, CreatePageDto } from '../page/dto/create-page.dto';
import { ContentOperation } from '../page/dto/update-page.dto';
import { McpAuditService } from './mcp-audit.service';
import { canWriteWithToken } from './mcp-permissions';
import { McpTextSerializer } from './mcp-text-serializer';
import { McpRequestContext } from './mcp.types';

@Injectable()
export class McpToolService {
  constructor(
    private readonly searchService: SearchService,
    private readonly pageRepo: PageRepo,
    private readonly pageAccessService: PageAccessService,
    private readonly pageService: PageService,
    private readonly spaceMemberRepo: SpaceMemberRepo,
    private readonly spaceRepo: SpaceRepo,
    private readonly serializer: McpTextSerializer,
    private readonly auditService: McpAuditService,
    private readonly environmentService: EnvironmentService,
    private readonly spaceAbility: SpaceAbilityFactory,
  ) {}

  async searchPages(
    input: { query: string; spaceId?: string; limit?: number },
    context: McpRequestContext,
  ): Promise<CallToolResult> {
    const limit = this.clampLimit(input.limit);
    const query = this.normalizeQuery(input.query);

    if (input.spaceId) {
      await this.assertVisibleSpace(input.spaceId, context);
    }

    const result = await this.searchService.searchPage(
      {
        query,
        spaceId: input.spaceId,
        limit,
        offset: 0,
      },
      { userId: context.user.id, workspaceId: context.workspace.id },
    );

    const scopedItems = await this.enrichSearchItems(
      result.items
        .filter((item: any) =>
          this.isSpaceInTokenScope(item.space?.id, context),
        )
        .slice(0, limit),
      context,
    );

    await this.auditService.log({
      workspaceId: context.workspace.id,
      actorId: context.token.id,
      actorType: 'mcp_token',
      event: AuditEvent.MCP_SEARCH,
      resourceType: AuditResource.MCP_TOKEN,
      resourceId: context.token.id,
      spaceId: input.spaceId,
      metadata: {
        tool: 'search_pages',
        resultCount: scopedItems.length,
        queryPreview: query.slice(0, 120),
      },
      ipAddress: context.ipAddress,
    });

    return this.result(
      scopedItems.length
        ? scopedItems
            .map(
              (item, index) =>
                `${index + 1}. ${item.title}\n${item.sourceUrl}${
                  item.excerpt ? `\n${item.excerpt}` : ''
                }`,
            )
            .join('\n\n')
        : 'No matching pages found.',
      { items: scopedItems },
    );
  }

  async getRelevantContext(
    input: {
      query: string;
      spaceId?: string;
      limit?: number;
      maxChars?: number;
    },
    context: McpRequestContext,
  ): Promise<CallToolResult> {
    const query = this.normalizeQuery(input.query);
    const maxChars = this.clampContextChars(input.maxChars);
    const searchResult = await this.searchPages(
      { query, spaceId: input.spaceId, limit: input.limit },
      context,
    );
    const searchItems = (searchResult.structuredContent as any).items ?? [];
    const items: any[] = [];
    const sections = [`Relevant Docmost context for: ${query}`];
    let remainingChars = maxChars;

    for (const searchItem of searchItems) {
      if (remainingChars <= 0) break;

      const page = await this.findReadablePage(searchItem.pageId, context);
      const markdown = this.serializer.serializePageContent(
        (page as any).content,
      );
      const content = this.takeChars(markdown, remainingChars);
      remainingChars = Math.max(remainingChars - content.length, 0);

      const item = {
        ...searchItem,
        content,
      };
      items.push(item);

      sections.push(
        [
          `## ${searchItem.title}`,
          `Source: ${searchItem.sourceUrl}`,
          searchItem.breadcrumbs?.length
            ? `Breadcrumbs: ${searchItem.breadcrumbs.join(' > ')}`
            : undefined,
          content,
        ]
          .filter(Boolean)
          .join('\n\n'),
      );
    }

    await this.auditService.log({
      workspaceId: context.workspace.id,
      actorId: context.token.id,
      actorType: 'mcp_token',
      event: AuditEvent.MCP_CONTEXT_READ,
      resourceType: AuditResource.MCP_TOKEN,
      resourceId: context.token.id,
      spaceId: input.spaceId,
      metadata: {
        tool: 'get_relevant_context',
        sourcePageCount: items.length,
        queryPreview: query.slice(0, 120),
        maxChars,
      },
      ipAddress: context.ipAddress,
    });

    return this.result(
      items.length
        ? sections.join('\n\n---\n\n')
        : `No relevant Docmost context found for: ${query}`,
      { query, items },
    );
  }

  async getPage(
    input: { pageId: string; format?: 'markdown' | 'json' },
    context: McpRequestContext,
  ): Promise<CallToolResult> {
    const asJson = input.format === 'json';
    const page = await this.pageRepo.findById(input.pageId, {
      includeContent: true,
      includeSpace: true,
      includeYdoc: asJson,
    });

    if (!page || page.deletedAt || page.workspaceId !== context.workspace.id) {
      throw new NotFoundException('Page not found');
    }

    this.assertTokenSpaceScope(page.spaceId, context);
    await this.pageAccessService.validateCanView(page, context.user);

    const sourceUrl = this.serializer.buildPageUrl(page as any);
    const jsonResult = asJson
      ? this.jsonPageResult(page, sourceUrl)
      : undefined;

    await this.auditService.log({
      workspaceId: context.workspace.id,
      actorId: context.token.id,
      actorType: 'mcp_token',
      event: AuditEvent.MCP_PAGE_READ,
      resourceType: AuditResource.PAGE,
      resourceId: page.id,
      spaceId: page.spaceId,
      metadata: {
        tool: 'get_page',
        sourceUrl,
        ...(asJson ? { format: 'json' } : {}),
      },
      ipAddress: context.ipAddress,
    });

    if (jsonResult) return jsonResult;

    const markdown = this.serializer.truncateForMcp(
      this.serializer.serializePageContent((page as any).content),
    );

    return this.result(
      `# ${page.title}\n\nSource: ${sourceUrl}\n\n${markdown}`,
      {
        page: {
          pageId: page.id,
          title: page.title,
          sourceUrl,
          space: (page as any).space,
          updatedAt: page.updatedAt,
          content: markdown,
        },
      },
    );
  }

  async listSpaces(context: McpRequestContext): Promise<CallToolResult> {
    const spaces = await this.spaceMemberRepo.getUserSpaces(context.user.id, {
      limit: 100,
    } as any);

    const items = spaces.items
      .filter((space: any) => this.isSpaceInTokenScope(space.id, context))
      .map((space: any) => ({
        id: space.id,
        name: space.name,
        slug: space.slug,
      }));

    return this.result(
      items.map((space) => `${space.name} (${space.slug})`).join('\n') ||
        'No spaces available.',
      { items },
    );
  }

  async listChildPages(
    input: { pageId?: string; spaceId?: string; limit?: number },
    context: McpRequestContext,
  ): Promise<CallToolResult> {
    if (!input.pageId && !input.spaceId) {
      throw new BadRequestException('Either pageId or spaceId is required');
    }

    const limit = this.clampLimit(input.limit);
    let spaceId = input.spaceId;
    let parentPageId = input.pageId;

    if (parentPageId) {
      const page = await this.pageRepo.findById(parentPageId);
      if (
        !page ||
        page.deletedAt ||
        page.workspaceId !== context.workspace.id
      ) {
        throw new NotFoundException('Page not found');
      }
      this.assertTokenSpaceScope(page.spaceId, context);
      await this.pageAccessService.validateCanView(page, context.user);
      spaceId = page.spaceId;
      // The input can be a slug id, the sidebar query needs the page UUID.
      parentPageId = page.id;
    } else {
      await this.assertVisibleSpace(spaceId, context);
    }

    const result = await this.pageService.getSidebarPages(
      spaceId,
      { limit } as any,
      parentPageId,
      context.user.id,
      false,
    );
    const space = await this.spaceRepo.findById(spaceId, context.workspace.id);

    const items = result.items.map((page: any) => ({
      pageId: page.id,
      title: page.title,
      parentPageId: page.parentPageId,
      hasChildren: page.hasChildren,
      sourceUrl: this.serializer.buildPageUrl({
        ...page,
        space: { slug: space?.slug || '' },
      } as any),
      updatedAt: page.updatedAt,
    }));

    return this.result(
      items.map((page) => `${page.title} (${page.pageId})`).join('\n') ||
        'No child pages found.',
      { items },
    );
  }

  async createPage(
    input: {
      title: string;
      parentPageId?: string;
      spaceId?: string;
      icon?: string;
      content?: string;
      format?: ContentFormat;
    },
    context: McpRequestContext,
  ): Promise<CallToolResult> {
    this.assertCanWrite(context);

    let spaceId = input.spaceId;
    let parentPageId: string | undefined;

    if (input.parentPageId) {
      const parent = await this.findEditablePage(input.parentPageId, context);
      if (spaceId && spaceId !== parent.spaceId) {
        throw new BadRequestException(
          'spaceId does not match the space of the parent page',
        );
      }
      spaceId = parent.spaceId;
      parentPageId = parent.id;
    } else {
      if (!spaceId) {
        throw new BadRequestException(
          'Either parentPageId or spaceId is required',
        );
      }
      await this.assertVisibleSpace(spaceId, context);
      const ability = await this.spaceAbility.createForUser(
        context.user,
        spaceId,
      );
      if (ability.cannot(SpaceCaslAction.Create, SpaceCaslSubject.Page)) {
        throw new ForbiddenException('No permission to create pages here');
      }
    }

    const dto: CreatePageDto = {
      title: input.title,
      icon: input.icon,
      parentPageId,
      spaceId,
      ...this.parseContent(input.content, input.format),
    };
    const created = await this.pageService.create(
      context.user.id,
      context.workspace.id,
      dto,
    );

    return this.pageWriteResult(
      'create_page',
      AuditEvent.MCP_PAGE_CREATED,
      'Page created',
      created.id,
      context,
    );
  }

  async updatePage(
    input: {
      pageId: string;
      title?: string;
      icon?: string;
      content?: string;
      operation?: ContentOperation;
      format?: ContentFormat;
      revision?: string;
    },
    context: McpRequestContext,
  ): Promise<CallToolResult> {
    this.assertCanWrite(context);

    if (!input.title && !input.icon && !input.content) {
      throw new BadRequestException(
        'Pass at least one of title, icon or content',
      );
    }
    if (input.content && !input.operation) {
      throw new BadRequestException(
        'operation is required when content is passed',
      );
    }

    if (input.revision && !input.content) {
      throw new BadRequestException('revision is only used with content');
    }

    let page = await this.findEditablePage(input.pageId, context);
    const content = this.parseContent(input.content, input.format);
    const checkRevision = Boolean(input.revision);

    if (checkRevision) {
      // Goes first, so a conflict leaves the title and icon untouched too.
      await this.pageService.updatePageContent(
        page.id,
        content.content,
        input.operation,
        content.format,
        context.user,
        input.revision,
      );
      // Saving the content changed the contributors, and update() below writes
      // them back from the page it is given.
      page = await this.findEditablePage(page.id, context);
    }

    await this.pageService.update(
      page,
      {
        pageId: page.id,
        title: input.title,
        icon: input.icon,
        ...(checkRevision ? {} : content),
        ...(input.content && !checkRevision
          ? { operation: input.operation }
          : {}),
      },
      context.user,
    );

    return this.pageWriteResult(
      'update_page',
      AuditEvent.MCP_PAGE_UPDATED,
      'Page updated',
      page.id,
      context,
      input.content ? { operation: input.operation } : undefined,
    );
  }

  async movePage(
    input: {
      pageId: string;
      afterPageId?: string;
      beforePageId?: string;
      parentPageId?: string;
    },
    context: McpRequestContext,
  ): Promise<CallToolResult> {
    this.assertCanWrite(context);

    const targets = [input.afterPageId, input.beforePageId, input.parentPageId];
    if (targets.filter(Boolean).length !== 1) {
      throw new BadRequestException(
        'Pass exactly one of afterPageId, beforePageId or parentPageId',
      );
    }

    const page = await this.findEditablePage(input.pageId, context);
    const ability = await this.spaceAbility.createForUser(
      context.user,
      page.spaceId,
    );
    if (ability.cannot(SpaceCaslAction.Edit, SpaceCaslSubject.Page)) {
      throw new ForbiddenException('No permission to move pages here');
    }

    const target = await this.findReadablePage(targets.find(Boolean), context);
    if (target.id === page.id) {
      throw new BadRequestException('A page cannot be moved next to itself');
    }
    if (target.spaceId !== page.spaceId) {
      throw new BadRequestException(
        'Pages can only be moved within the same space',
      );
    }

    const parentPageId: string | null = input.parentPageId
      ? target.id
      : target.parentPageId;

    if (parentPageId && parentPageId !== page.parentPageId) {
      await this.findEditablePage(parentPageId, context);
      const ancestors = await this.pageService.getPageBreadCrumbs(parentPageId);
      if (ancestors.some((ancestor) => ancestor.id === page.id)) {
        throw new BadRequestException('A page cannot be moved into itself');
      }
    }

    const position = input.parentPageId
      ? await this.pageService.nextPagePosition(page.spaceId, target.id)
      : await this.pageService.getPositionNextTo(
          target,
          input.afterPageId ? 'after' : 'before',
          page.id,
        );

    await this.pageService.movePage(
      { pageId: page.id, position, parentPageId },
      page,
    );

    return this.pageWriteResult(
      'move_page',
      AuditEvent.MCP_PAGE_MOVED,
      'Page moved',
      page.id,
      context,
      { oldParentPageId: page.parentPageId, parentPageId },
    );
  }

  async deletePage(
    input: { pageId: string },
    context: McpRequestContext,
  ): Promise<CallToolResult> {
    this.assertCanWrite(context);

    const page = await this.findEditablePage(input.pageId, context);
    await this.pageService.removePage(
      page.id,
      context.user.id,
      context.workspace.id,
    );

    await this.logPageWrite(
      'delete_page',
      AuditEvent.MCP_PAGE_TRASHED,
      page,
      context,
      { title: page.title },
    );

    return this.result(
      `Page moved to trash: ${page.title}\nChild pages were moved with it. Restore it from the trash in Docmost.`,
      { page: { pageId: page.id, title: page.title, trashed: true } },
    );
  }

  getContext(context: McpRequestContext): CallToolResult {
    return this.result(
      `Workspace: ${context.workspace.name}\nUser: ${context.user.name}\nToken: ${context.token.name}\nAccess: ${
        canWriteWithToken(context) ? 'read and write' : 'read-only'
      }`,
      {
        workspace: {
          id: context.workspace.id,
          name: context.workspace.name,
        },
        user: {
          id: context.user.id,
          name: context.user.name,
        },
        token: {
          name: context.token.name,
          allowedSpaceIds: context.token.allowedSpaceIds,
          canWrite: canWriteWithToken(context),
        },
      },
    );
  }

  private result(text: string, structuredContent: Record<string, any>) {
    return {
      content: [{ type: 'text' as const, text }],
      structuredContent,
    };
  }

  /**
   * The text is pure JSON so a client can parse it. A cut document must never be
   * written back, so an oversized page is an error instead of being truncated.
   */
  private jsonPageResult(page: Page, sourceUrl: string): CallToolResult {
    const { content, revision } = this.pageService.getContentWithRevision(page);
    const length = JSON.stringify(content).length;
    const max = this.environmentService.getMcpMaxPageChars();
    if (length > max) {
      throw new BadRequestException(
        `Page is too large to read as json: ${length} characters, the limit is ${max}. Read it as markdown.`,
      );
    }

    const result = {
      pageId: page.id,
      title: page.title,
      icon: page.icon,
      parentPageId: page.parentPageId,
      sourceUrl,
      space: (page as any).space,
      updatedAt: page.updatedAt,
      revision,
      content,
    };
    return this.result(JSON.stringify(result), { page: result });
  }

  private clampLimit(limit?: number): number {
    const max = this.environmentService.getMcpMaxSearchResults();
    if (!limit) return max;
    return Math.min(Math.max(limit, 1), max);
  }

  private clampContextChars(maxChars?: number): number {
    const max = this.environmentService.getMcpMaxPageChars();
    if (!maxChars) return max;
    return Math.min(Math.max(maxChars, 1000), max);
  }

  private normalizeQuery(query: string): string {
    return query.trim().replace(/\s+/g, ' ');
  }

  private takeChars(markdown: string, maxChars: number): string {
    if (markdown.length <= maxChars) return markdown;
    return `${markdown.slice(0, maxChars).trimEnd()}\n\n[Context truncated]`;
  }

  private async enrichSearchItems(
    items: any[],
    context: McpRequestContext,
  ): Promise<any[]> {
    return Promise.all(
      items.map(async (item: any) => {
        const parent = await this.findVisibleParent(item.parentPageId, context);
        const breadcrumbs = [
          item.space?.name,
          parent?.title,
          item.title,
        ].filter(Boolean);

        return {
          pageId: item.id,
          title: item.title,
          parentPageId: item.parentPageId,
          parentTitle: parent?.title,
          breadcrumbs,
          excerpt: this.serializer.stripHtml(item.highlight),
          space: item.space
            ? {
                id: item.space.id,
                name: item.space.name,
                slug: item.space.slug,
              }
            : undefined,
          sourceUrl: this.serializer.buildPageUrl(item),
          updatedAt: item.updatedAt,
        };
      }),
    );
  }

  private async findVisibleParent(
    parentPageId: string | null | undefined,
    context: McpRequestContext,
  ): Promise<any | undefined> {
    if (!parentPageId) return undefined;

    try {
      const parent = await this.pageRepo.findById(parentPageId, {
        includeSpace: true,
      });
      if (
        !parent ||
        parent.deletedAt ||
        parent.workspaceId !== context.workspace.id
      ) {
        return undefined;
      }
      this.assertTokenSpaceScope(parent.spaceId, context);
      await this.pageAccessService.validateCanView(parent, context.user);
      return parent;
    } catch {
      return undefined;
    }
  }

  private async findReadablePage(
    pageId: string,
    context: McpRequestContext,
  ): Promise<any> {
    const page = await this.pageRepo.findById(pageId, {
      includeContent: true,
      includeSpace: true,
    });

    if (!page || page.deletedAt || page.workspaceId !== context.workspace.id) {
      throw new NotFoundException('Page not found');
    }

    this.assertTokenSpaceScope(page.spaceId, context);
    await this.pageAccessService.validateCanView(page, context.user);
    return page;
  }

  private assertCanWrite(context: McpRequestContext): void {
    if (!canWriteWithToken(context)) {
      throw new ForbiddenException('MCP token is read-only');
    }
  }

  private async findEditablePage(
    pageId: string,
    context: McpRequestContext,
  ): Promise<Page> {
    const page = await this.pageRepo.findById(pageId);

    if (!page || page.deletedAt || page.workspaceId !== context.workspace.id) {
      throw new NotFoundException('Page not found');
    }

    this.assertTokenSpaceScope(page.spaceId, context);
    await this.pageAccessService.validateCanEdit(page, context.user);
    return page;
  }

  private parseContent(
    content?: string,
    format: ContentFormat = 'markdown',
  ): { content?: string | object; format?: ContentFormat } {
    if (!content) return {};
    if (format !== 'json') return { content, format };

    try {
      const parsed = JSON.parse(content);
      if (parsed && typeof parsed === 'object') {
        return { content: parsed, format };
      }
    } catch {
      // handled below
    }
    throw new BadRequestException(
      'content must be a serialized ProseMirror document when format is json',
    );
  }

  private async pageWriteResult(
    tool: string,
    event: AuditEventType,
    message: string,
    pageId: string,
    context: McpRequestContext,
    metadata?: Record<string, any>,
  ): Promise<CallToolResult> {
    const page = await this.pageRepo.findById(pageId, { includeSpace: true });
    const sourceUrl = this.serializer.buildPageUrl(page as any);

    await this.logPageWrite(tool, event, page, context, {
      sourceUrl,
      ...metadata,
    });

    return this.result(`${message}: ${page.title}\n${sourceUrl}`, {
      page: {
        pageId: page.id,
        title: page.title,
        icon: page.icon,
        parentPageId: page.parentPageId,
        spaceId: page.spaceId,
        sourceUrl,
        updatedAt: page.updatedAt,
      },
    });
  }

  private async logPageWrite(
    tool: string,
    event: AuditEventType,
    page: Page,
    context: McpRequestContext,
    metadata: Record<string, any>,
  ): Promise<void> {
    await this.auditService.log({
      workspaceId: context.workspace.id,
      actorId: context.token.id,
      actorType: 'mcp_token',
      event,
      resourceType: AuditResource.PAGE,
      resourceId: page.id,
      spaceId: page.spaceId,
      metadata: { tool, userId: context.user.id, ...metadata },
      ipAddress: context.ipAddress,
    });
  }

  private async assertVisibleSpace(
    spaceId: string | undefined,
    context: McpRequestContext,
  ) {
    if (!spaceId) throw new BadRequestException('spaceId is required');
    this.assertTokenSpaceScope(spaceId, context);
    const visibleSpaceIds = await this.spaceMemberRepo.getUserSpaceIds(
      context.user.id,
    );
    if (!visibleSpaceIds.includes(spaceId)) {
      throw new ForbiddenException('MCP token cannot access this space');
    }
  }

  private assertTokenSpaceScope(
    spaceId: string,
    context: McpRequestContext,
  ): void {
    if (!this.isSpaceInTokenScope(spaceId, context)) {
      throw new ForbiddenException('MCP token cannot access this space');
    }
  }

  private isSpaceInTokenScope(
    spaceId: string | undefined,
    context: McpRequestContext,
  ): boolean {
    return (
      !context.token.allowedSpaceIds.length ||
      (Boolean(spaceId) && context.token.allowedSpaceIds.includes(spaceId))
    );
  }
}
