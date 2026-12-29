import { throwIfDbError } from "@/lib/api";

const PAGE = 500;

/** Every row of a query: the API returns a limited number at a time, and a cut-off list would hide some. */
export async function allRows<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: Parameters<typeof throwIfDbError>[0] }>): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const { data, error } = await page(rows.length, rows.length + PAGE - 1);
    throwIfDbError(error);
    const batch = (data ?? []) as T[];
    rows.push(...batch);
    if (batch.length === 0) return rows;
  }
}
