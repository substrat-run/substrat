/**
 * The image fields of a tool's result, lifted into MCP image content (#3459).
 *
 * Only the fields the operation declares in `mcp.images` are read: nothing is recognised
 * by its shape, so a tool that declares none answers exactly as it did.
 */
import {
  MCP_IMAGE_MAX_BYTES,
  MCP_IMAGE_MIME_TYPES,
  MCP_REQUEST_IMAGES_MAX_BYTES,
  type McpImage,
} from '@substrat-run/contracts';

/** The MCP content block an image is sent as. */
export type McpImageContent = { readonly type: 'image' } & McpImage;

/** The image bytes one request has answered with so far, shared by the calls of a batch. */
export interface ImageBudget {
  used: number;
}

export interface LiftedImages {
  /** The image blocks, in declared order. Empty when `refusal` is set. */
  readonly images: readonly McpImageContent[];
  /** The result without the image fields, so no image is sent a second time as text. */
  readonly rest: unknown;
  /** Why the images cannot be sent. Names the field and the limit, never the data. */
  readonly refusal?: string;
}

/** Any character outside standard base64. A search for one never backtracks. */
const NOT_BASE64 = /[^A-Za-z0-9+/]/;

/** One field's image and its decoded size, or what is wrong with it. */
function read(value: unknown): { image: McpImageContent; bytes: number } | string {
  const { data, mimeType } = (typeof value === 'object' ? value : {}) as { data?: unknown; mimeType?: unknown };
  if (typeof data !== 'string' || typeof mimeType !== 'string') return 'is not an image ({ data, mimeType })';
  const allowed = MCP_IMAGE_MIME_TYPES.find((t) => t === mimeType);
  if (!allowed) return `has a mimeType that is not one of ${MCP_IMAGE_MIME_TYPES.join(', ')}`;
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  const bytes = Math.floor((data.length * 3) / 4) - padding;
  // Size first, from the length alone, so an oversized string is never scanned.
  if (bytes > MCP_IMAGE_MAX_BYTES) return `is ${bytes} bytes, over the limit of ${MCP_IMAGE_MAX_BYTES} bytes per image`;
  if (data.length === 0 || data.length % 4 !== 0 || NOT_BASE64.test(data.slice(0, data.length - padding))) {
    return 'is not standard base64 (no data: prefix, no line breaks)';
  }
  return { image: { type: 'image', data, mimeType: allowed }, bytes };
}

/**
 * Take the `fields` of `value` out as images. All or none: one that cannot be sent refuses
 * the lot, and only images that are sent are counted against `budget`.
 *
 * A field that is absent or `null` is no image and stays as it was. A result that is not a
 * single object has no fields to lift.
 */
export function liftImages(value: unknown, fields: readonly string[], budget: ImageBudget): LiftedImages {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return { images: [], rest: value };
  const entry = value as Record<string, unknown>;
  const present = [...new Set(fields)].filter((f) => Object.hasOwn(entry, f) && entry[f] !== null);
  if (present.length === 0) return { images: [], rest: value };
  // `fromEntries` defines own properties, so a column named `__proto__` survives.
  const rest = Object.fromEntries(Object.entries(entry).filter(([k]) => !present.includes(k)));

  const images: McpImageContent[] = [];
  let bytes = 0;
  for (const field of present) {
    const one = read(entry[field]);
    if (typeof one === 'string') return { images: [], rest, refusal: `image "${field}" ${one}` };
    images.push(one.image);
    bytes += one.bytes;
  }
  if (budget.used + bytes > MCP_REQUEST_IMAGES_MAX_BYTES) {
    return {
      images: [],
      rest,
      refusal:
        `${present.map((f) => `image "${f}"`).join(', ')} would bring this request to ${budget.used + bytes} image bytes, ` +
        `over the limit of ${MCP_REQUEST_IMAGES_MAX_BYTES} bytes per request`,
    };
  }
  budget.used += bytes;
  return { images, rest };
}
