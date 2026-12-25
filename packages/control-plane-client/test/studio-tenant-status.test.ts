import { describe, expect, it } from 'vitest';
import { ControlPlaneClient, ControlPlaneError } from '../src/index.js';

const TENANT = '01M6M2KNCVEV3AFPHTAMYRMC1X';

const client = (answer: () => Response, seen: string[] = []) =>
  new ControlPlaneClient({
    baseUrl: 'https://control-plane',
    actor: 'builder-studio',
    serviceToken: 's',
    fetch: (async (url: string, init: RequestInit = {}) => {
      seen.push(`${init.method} ${url} ${String(init.body)}`);
      return answer();
    }) as unknown as typeof globalThis.fetch,
  });

describe("the studio's read of whether a tenant is reaped (#4379)", () => {
  it('reads the status, and null for a tenant the plane does not know', async () => {
    const seen: string[] = [];
    expect(await client(() => Response.json({ status: 'reaped' }), seen).studioTenantStatus(TENANT as never)).toBe('reaped');
    expect(seen).toEqual([`POST https://control-plane/internal/builder/tenant-status {"tenantId":"${TENANT}"}`]);
    expect(await client(() => Response.json({ status: null })).studioTenantStatus(TENANT as never)).toBeNull();
  });

  it('throws for a plane without the door, or an answer in another shape, rather than reading either as unknown', async () => {
    await expect(client(() => Response.json({ detail: 'not found' }, { status: 404 })).studioTenantStatus(TENANT as never)).rejects.toBeInstanceOf(ControlPlaneError);
    await expect(client(() => Response.json({ status: 'gone' })).studioTenantStatus(TENANT as never)).rejects.toBeInstanceOf(ControlPlaneError);
  });
});
