import {orderBy} from 'es-toolkit';
import {z} from 'zod';

const PAGE_SIZES = Object.freeze([10, 25, 50, 100]);
const DEFAULT_PAGE_SIZE = 50;
const MAX_SEARCH_LENGTH = 200;
const SEARCH_FIELDS = Object.freeze([
  'projectName',
  'environmentName',
  'resourceName',
  'service',
  'image',
  'name',
]);
const SORT_FIELDS = Object.freeze([
  'projectName',
  'environmentName',
  'resourceName',
  'service',
]);

export function createResourceListInput(filters) {
  const filterKeys = filters.map(option => option.key);
  return z.strictObject({
    q: z.string().trim().max(MAX_SEARCH_LENGTH).default(''),
    filter: z.enum(filterKeys).default(filterKeys[0]),
    page: z.number().int().min(1).default(1),
    size: z.literal([...PAGE_SIZES]).default(DEFAULT_PAGE_SIZE),
  });
}

function matchesSearch(row, q) {
  if (q === '') {
    return true;
  }
  const needle = q.toLowerCase();
  return SEARCH_FIELDS.some(field =>
    String(row[field] ?? '')
      .toLowerCase()
      .includes(needle),
  );
}

function toGroupKey(row) {
  return `${row.projectName}\u0000${row.environmentName}`;
}

function summarizeGroups(rows, isEnabled) {
  const summaries = new Map();
  rows.forEach((row, index) => {
    const key = toGroupKey(row);
    const summary = summaries.get(key) ?? {
      firstIndex: index,
      total: 0,
      enabledCount: 0,
    };
    summary.total += 1;
    summary.enabledCount += isEnabled(row) ? 1 : 0;
    summaries.set(key, summary);
  });
  return summaries;
}

export function buildResourceList(rows, query, {filters, isEnabled}) {
  const searched = orderBy(
    rows.filter(row => matchesSearch(row, query.q)),
    SORT_FIELDS,
    SORT_FIELDS.map(() => 'asc'),
  );
  const filterOptions = filters.map(option => ({
    key: option.key,
    label: option.label,
    count: searched.filter(option.match).length,
  }));
  const activeFilter =
    filters.find(option => option.key === query.filter) ?? filters[0];
  const matched = searched.filter(activeFilter.match);
  const total = matched.length;
  const totalPages = Math.max(1, Math.ceil(total / query.size));
  const page = Math.min(query.page, totalPages);
  const offset = (page - 1) * query.size;
  const pageRows = matched.slice(offset, offset + query.size);
  const summaries = summarizeGroups(matched, isEnabled);
  const groups = [];
  for (const row of pageRows) {
    const key = toGroupKey(row);
    if (groups.at(-1)?.key !== key) {
      const summary = summaries.get(key);
      groups.push({
        key,
        projectName: row.projectName,
        environmentName: row.environmentName,
        total: summary.total,
        enabledCount: summary.enabledCount,
        isContinued: summary.firstIndex < offset,
        rows: [],
      });
    }
    groups.at(-1).rows.push(row);
  }
  return {
    q: query.q,
    filter: activeFilter.key,
    filters: filterOptions,
    page,
    size: query.size,
    pageSizes: PAGE_SIZES,
    total,
    totalPages,
    from: total === 0 ? 0 : offset + 1,
    to: offset + pageRows.length,
    groups,
  };
}
