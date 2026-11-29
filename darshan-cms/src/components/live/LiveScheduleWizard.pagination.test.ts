import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '@/api/apiClient';
import { presentationsApi } from '@/api/domains/presentations';
import { allPresentations } from './LiveScheduleWizard';

describe('Live fallback presentation pagination against actual backend envelope', () => {
  afterEach(() => vi.restoreAllMocks());
  for (const total of [101, 201]) it(`loads all ${total} presentations from pagination.total including later-page IDs`, async () => {
    const signal = new AbortController().signal;
    const calls: number[] = [];
    vi.spyOn(apiClient, 'request').mockImplementation(async (input: any) => {
      const page = Number(input.query.page); calls.push(page); expect(input.signal).toBe(signal);
      return { items: Array.from({ length: Math.min(100, total - (page - 1) * 100) }, (_, offset) => ({
        id: `presentation-${(page - 1) * 100 + offset + 1}`, name: `Fallback ${(page - 1) * 100 + offset + 1}`,
      })), pagination: { page, limit: 100, total } } as any;
    });
    const rows = await allPresentations(signal);
    expect(rows).toHaveLength(total);
    expect(rows.at(-1)).toMatchObject({ id: `presentation-${total}`, name: `Fallback ${total}` });
    expect(calls).toEqual(total === 101 ? [1, 2] : [1, 2, 3]);
  });
  it('surfaces a later-page failure instead of returning a partial chooser as complete', async () => {
    vi.spyOn(apiClient, 'request').mockImplementation(async (input: any) => {
      if (input.query.page === 2) throw new Error('Owned second page unavailable');
      return { items: Array.from({ length: 100 }, (_, i) => ({ id: `p-${i}`, name: `Fallback ${i}` })), pagination: { page: 1, limit: 100, total: 201 } } as any;
    });
    await expect(allPresentations()).rejects.toThrow('Owned second page unavailable');
  });
  it('normalizes the production envelope at the API boundary for every current consumer', async () => {
    vi.spyOn(apiClient, 'request').mockResolvedValue({ items: [], pagination: { page: 2, limit: 100, total: 201 } } as any);
    expect(await presentationsApi.list({ page: 2, limit: 100 })).toMatchObject({ page: 2, limit: 100, total: 201 });
  });
});
