import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema
} from '@modelcontextprotocol/sdk/types.js';
import { getToolsForScopes } from '@ssoc/contracts';
import { DomainError } from '@ssoc/domain';
import { newId, type Principal, type SsocServices } from '@ssoc/services';
import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * Creates a stateless per-request MCP Server bound to the verified OAuth Principal.
 * No account authority ever lives in a session ID.
 * Tools are filtered by the caller's scopes on tools/list AND enforced again on every tools/call.
 */
export function createMcpServerForPrincipal(services: SsocServices, principal: Principal): Server {
  const server = new Server(
    { name: 'ssoc-v2', version: '2.0.0' },
    {
      capabilities: {
        tools: {}
      }
    }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const allowedTools = getToolsForScopes(principal.scopes);
    return {
      tools: allowedTools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
        annotations: tool.annotations
      }))
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const toolName = request.params.name;
    const args = request.params.arguments ?? {};
    try {
      const { structuredContent } = await services.tools.call(principal, toolName, args);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(structuredContent)
          }
        ],
        structuredContent
      };
    } catch (err) {
      const traceId = newId('tr');
      const envelope =
        err instanceof DomainError
          ? err.toEnvelope(traceId)
          : new DomainError('INTERNAL', err instanceof Error ? err.message : 'Unexpected server error').toEnvelope(traceId);
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: JSON.stringify(envelope)
          }
        ]
      };
    }
  });

  return server;
}

/**
 * Handles a stateless Streamable HTTP MCP request after OAuth bearer verification.
 */
export async function handleMcpHttpRequest(
  services: SsocServices,
  principal: Principal,
  req: IncomingMessage,
  res: ServerResponse,
  parsedBody?: unknown
): Promise<void> {
  const server = createMcpServerForPrincipal(services, principal);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // Stateless: no authority in session IDs
    enableJsonResponse: true
  });

  res.on('close', () => {
    void transport.close();
    void server.close();
  });

  await server.connect(transport);
  await transport.handleRequest(req, res, parsedBody);
}
