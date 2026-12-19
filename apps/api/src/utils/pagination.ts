export interface PaginationParams {
  page: number;
  limit: number;
  skip: number;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

/**
 * Standard pagination parser across list endpoints: default 20, max 50 per page.
 */
export function parsePagination(
  query: Record<string, any>,
  defaultLimit = 20,
  maxLimit = 50
): PaginationParams {
  const page = Math.max(1, parseInt(String(query?.page ?? '1'), 10) || 1);
  const rawLimit = parseInt(String(query?.limit ?? defaultLimit), 10);
  const limit = Math.min(maxLimit, Math.max(1, Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : defaultLimit));
  return {
    page,
    limit,
    skip: (page - 1) * limit,
  };
}

export function buildPaginationMeta(page: number, limit: number, total: number): PaginationMeta {
  return {
    page,
    limit,
    total,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}
