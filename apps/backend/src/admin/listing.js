/**
 * 管理端记录列表共用的排序与分页。排序参数写成 sort=cost（升序）或 sort=-cost（降序），
 * 只接受列表自己声明的列；同一页有多张表时用后缀区分（sort_rejected、page_rejected）。
 */
export const PER_PAGE = 50;

/** 读取排序参数；不在 keys 里时用 fallback。 */
export function readSort(value, keys, fallback) {
  const parse = (text) => ({ key: text.replace(/^-/, ''), desc: text.startsWith('-') });
  const picked = parse(String(value ?? ''));
  return keys.includes(picked.key) ? picked : parse(fallback);
}

export const readPage = (value) => {
  const page = Number.parseInt(value, 10);
  return Number.isInteger(page) && page > 1 ? Math.min(page, 100_000) : 1;
};

/** 查询参数里只接受 options 声明的取值，其余按未设置处理。 */
export const pick = (value, options) => (Object.hasOwn(options, String(value ?? '')) ? String(value) : '');
export const searchTerm = (value) => String(value || '').trim().slice(0, 254);
/** LIKE 的包含匹配：转义通配符。 */
export const likeTerm = (term) => `%${term.replace(/[%_\\]/g, '\\$&')}%`;

/** 收集 SQL 参数，返回占位符。 */
export function binder(params = []) {
  return { params, bind: (value) => { params.push(value); return `$${params.length}`; } };
}

/** ORDER BY 子句：columns 是「列名 → SQL 表达式」，空值始终排在最后，最后按 tie 保证顺序稳定。 */
export const orderBy = (sort, columns, tie) => `ORDER BY ${columns[sort.key]} ${sort.desc ? 'DESC' : 'ASC'} NULLS LAST, ${tie}`;

/**
 * 查一页记录。source 是 FROM 之后的内容（含 WHERE），columns 的键就是可排序的列。
 * 页码超出时回到最后一页。返回 { rows, total, page, pages, sort, suffix }。
 */
export async function pagedList(db, { select = '*', source, params = [], columns, tie, query = {}, suffix = '', fallback, perPage = PER_PAGE }) {
  const sort = readSort(query[`sort${suffix}`], Object.keys(columns), fallback);
  const { rows: [{ total }] } = await db.query(`SELECT COUNT(*)::int AS total FROM ${source}`, params);
  const pages = Math.max(1, Math.ceil(total / perPage));
  const page = Math.min(readPage(query[`page${suffix}`]), pages);
  const { rows } = await db.query(
    `SELECT ${select} FROM ${source} ${orderBy(sort, columns, tie)} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, perPage, (page - 1) * perPage],
  );
  return { rows, total, page, pages, sort, suffix };
}
