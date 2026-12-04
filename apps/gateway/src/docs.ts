// API documentation in the browser: Swagger UI of the gateway contract at /api/docs, the document
// itself at /api/docs/json. The document is the one generated from contracts/openapi
// (`pnpm contracts:gen`), so what is shown is what the gateway routes and the services validate.
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import type { FastifyInstance } from '@heatmap/common';
import { openApiDocuments } from '@heatmap/contracts';

export const DOCS_PREFIX = '/api/docs';

/**
 * The page and its assets come from the gateway itself; nothing from other origins. Requests made
 * with "Try it out" go to the same origin (/api/v1).
 */
const DOCS_CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "img-src 'self' data:",
  "script-src 'self'",
  "script-src-attr 'none'",
  "style-src 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
].join('; ');

export async function registerDocs(app: FastifyInstance): Promise<void> {
  await app.register(swagger, {
    mode: 'static',
    specification: { document: structuredClone(openApiDocuments.gateway) as never },
  });
  await app.register(swaggerUi, {
    routePrefix: DOCS_PREFIX,
    staticCSP: DOCS_CSP,
    uiConfig: {
      docExpansion: 'list',
      deepLinking: true,
      defaultModelsExpandDepth: 0,
      displayRequestDuration: true,
      tryItOutEnabled: false,
      persistAuthorization: false,
      validatorUrl: null,
    },
  });
}
