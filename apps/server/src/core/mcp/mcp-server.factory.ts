import { Injectable } from '@nestjs/common';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod/v4';
import { canWriteWithToken } from './mcp-permissions';
import { McpToolService } from './mcp-tool.service';
import { McpRequestContext } from './mcp.types';

const readOnlyAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
};

const contentFormat = z.enum(['markdown', 'json', 'html']);

@Injectable()
export class McpServerFactory {
  constructor(private readonly toolService: McpToolService) {}

  createServer(context: McpRequestContext): McpServer {
    const server = new McpServer({
      name: 'docmost-knowledge-source',
      version: '0.3.0',
    });

    server.registerTool(
      'search_pages',
      {
        title: 'Search pages',
        description: 'Search visible Docmost pages by query.',
        inputSchema: {
          query: z.string().min(1),
          spaceId: z.string().uuid().optional(),
          limit: z.number().int().min(1).max(100).optional(),
        },
        annotations: readOnlyAnnotations,
      },
      (input) => this.toolService.searchPages(input, context),
    );

    server.registerTool(
      'get_page',
      {
        title: 'Get page',
        description:
          'Read a visible Docmost page as clean Markdown. Markdown loses page mentions and other Docmost-specific data, so to edit inside a page read it with format json, change the document and send it to update_page with operation replace, format json and the returned revision.',
        inputSchema: {
          pageId: z.string().min(1),
          format: z
            .enum(['markdown', 'json'])
            .optional()
            .describe(
              'markdown by default. json returns the full ProseMirror document and its revision, or an error if the page is too large.',
            ),
        },
        annotations: readOnlyAnnotations,
      },
      (input) => this.toolService.getPage(input, context),
    );

    server.registerTool(
      'list_spaces',
      {
        title: 'List spaces',
        description: 'List spaces visible to the MCP token user.',
        annotations: readOnlyAnnotations,
      },
      () => this.toolService.listSpaces(context),
    );

    server.registerTool(
      'list_child_pages',
      {
        title: 'List child pages',
        description:
          'List visible root pages in a space or children of a page.',
        inputSchema: {
          pageId: z.string().min(1).optional(),
          spaceId: z.string().uuid().optional(),
          limit: z.number().int().min(1).max(100).optional(),
        },
        annotations: readOnlyAnnotations,
      },
      (input) => this.toolService.listChildPages(input, context),
    );

    server.registerTool(
      'get_relevant_context',
      {
        title: 'Get relevant context',
        description:
          'Search visible Docmost pages and return a compact Markdown context bundle.',
        inputSchema: {
          query: z.string().min(1),
          spaceId: z.string().uuid().optional(),
          limit: z.number().int().min(1).max(20).optional(),
          maxChars: z.number().int().min(1000).max(80000).optional(),
        },
        annotations: readOnlyAnnotations,
      },
      (input) => this.toolService.getRelevantContext(input, context),
    );

    server.registerTool(
      'get_mcp_context',
      {
        title: 'Get MCP context',
        description: 'Show the authenticated workspace, user, and token scope.',
        annotations: readOnlyAnnotations,
      },
      () => this.toolService.getContext(context),
    );

    if (canWriteWithToken(context)) {
      this.registerWriteTools(server, context);
    }

    return server;
  }

  private registerWriteTools(
    server: McpServer,
    context: McpRequestContext,
  ): void {
    server.registerTool(
      'create_page',
      {
        title: 'Create page',
        description:
          'Create a Docmost page. Pass parentPageId to nest it under a page, or spaceId to create it at the root of a space.',
        inputSchema: {
          title: z.string().trim().min(1),
          parentPageId: z.string().min(1).optional(),
          spaceId: z.string().uuid().optional(),
          icon: z.string().min(1).optional().describe('A single emoji.'),
          content: z.string().min(1).optional(),
          format: contentFormat
            .optional()
            .describe(
              'Content format, markdown by default. For json pass a serialized ProseMirror document.',
            ),
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
        },
      },
      (input) => this.toolService.createPage(input, context),
    );

    server.registerTool(
      'update_page',
      {
        title: 'Update page',
        description:
          'Change the title, icon or content of a Docmost page. Replacing content with markdown can drop Docmost-specific blocks; use append, prepend or json to keep them.',
        inputSchema: {
          pageId: z.string().min(1),
          title: z.string().trim().min(1).optional(),
          icon: z.string().min(1).optional().describe('A single emoji.'),
          content: z.string().min(1).optional(),
          operation: z
            .enum(['append', 'prepend', 'replace'])
            .optional()
            .describe('Required when content is passed.'),
          format: contentFormat
            .optional()
            .describe(
              'Content format, markdown by default. For json pass a serialized ProseMirror document.',
            ),
          revision: z
            .string()
            .min(1)
            .optional()
            .describe(
              'Revision from get_page with format json. The content is written only if the page has not changed since. Pass it whenever you replace content you have read.',
            ),
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
        },
      },
      (input) => this.toolService.updatePage(input, context),
    );

    server.registerTool(
      'move_page',
      {
        title: 'Move page',
        description:
          'Change where a Docmost page stands in the page tree of its space; its child pages move with it. Pass exactly one of afterPageId, beforePageId or parentPageId.',
        inputSchema: {
          pageId: z.string().min(1),
          afterPageId: z
            .string()
            .min(1)
            .optional()
            .describe('Place the page right after this one, on its level.'),
          beforePageId: z
            .string()
            .min(1)
            .optional()
            .describe('Place the page right before this one, on its level.'),
          parentPageId: z
            .string()
            .min(1)
            .optional()
            .describe('Place the page last among the children of this one.'),
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      (input) => this.toolService.movePage(input, context),
    );

    server.registerTool(
      'delete_page',
      {
        title: 'Move page to trash',
        description:
          'Move a Docmost page and all of its child pages to the trash. They can be restored from the trash in Docmost.',
        inputSchema: {
          pageId: z.string().min(1),
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: true,
        },
      },
      (input) => this.toolService.deletePage(input, context),
    );
  }
}
