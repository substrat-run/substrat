/**
 * An image an MCP tool answers with (#3459).
 *
 * An operation declares which of its `output` fields hold one (`mcp: { images: ['picture'] }`),
 * and the MCP mount sends each as an MCP image content block. The field is part of the
 * declared output like any other: HTTP answers it as the JSON below, and only the MCP
 * rendering differs.
 */
import { z } from 'zod';

/**
 * The image types a tool may answer with: the raster formats model APIs read. SVG is
 * left out on purpose, since it is a document that can carry script.
 */
export const MCP_IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export type McpImageMimeType = (typeof MCP_IMAGE_MIME_TYPES)[number];

/** The most bytes one image may be, decoded: 1 MiB. A larger one is refused, never cut. */
export const MCP_IMAGE_MAX_BYTES = 1024 * 1024;

/**
 * The most image bytes, decoded, one MCP request may answer with: 4 MiB. A batch of tool
 * calls shares it, since they share one response.
 */
export const MCP_REQUEST_IMAGES_MAX_BYTES = 4 * 1024 * 1024;

/**
 * The shape of an image field: `data` is standard base64 (no `data:` prefix, no line
 * breaks). The size and the encoding are judged by the mount, where the refusal can say
 * which field it was.
 */
export const mcpImage = z.object({
  data: z.string(),
  mimeType: z.enum(MCP_IMAGE_MIME_TYPES),
});
export type McpImage = z.infer<typeof mcpImage>;
