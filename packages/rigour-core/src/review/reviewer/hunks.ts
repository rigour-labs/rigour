/**
 * The hunks of a diff, and what Rigour can say of a change from them without a model: which files no model reviews
 * (lockfiles, generated files), how much is left to read, whether it touches data, and whether it edits a migration.
 */

export interface Hunk {
    file: string;
    /** The hunk as it appears in the diff, its file header included. */
    text: string;
    added: string[];
    removed: string[];
    newFile: boolean;
}

/** Prose: it reads and writes no data, whatever it quotes. Matched by extension only: a `docs/` folder holds code too. */
const PROSE = /\.(md|mdx|txt|rst|adoc)$/i;
/**
 * The only files no model needs to review: lockfiles, snapshots, source maps, minified bundles and files a generator marks
 * as its own (`__generated__/`, `.generated.`, protobuf output). Everything else is reviewed, whatever its
 * language: a missed skip costs a little, a wrong one leaves code unreviewed.
 */
const SKIP = [
    /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|poetry\.lock|Pipfile\.lock|uv\.lock|go\.sum|Gemfile\.lock|composer\.lock|bun\.lockb?)$/,
    /\.snap$/, /\.(js|css|d\.ts)\.map$/, /\.min\.(js|css)$/,
    /(^|\/)__generated__\//, /\.generated\.[A-Za-z0-9]+$/, /\.pb\.go$/, /_pb2(_grpc)?\.pyi?$/, /_pb\.(js|ts|d\.ts)$/,
];
const MIGRATION = /(^|\/)(migrations?|db\/migrate)\/|\.sql$|(^|\/)schema\.prisma$/i;

/**
 * Lines that read data, looked for in every file (SQL sits in any language's strings). Each names a query API, not a word any code uses: `Array.from`, `map.get`,
 * `items.filter` and a `limit` variable are not reads.
 */
const READS = [
    // SQL, in a .sql file or a string
    /\bselect\s[\s\S]{0,80}?\bfrom\s+[A-Za-z_"`[]|\binsert\s+into\b|\bupdate\s+[A-Za-z_"`.]+\s+set\b|\bdelete\s+from\b|\bcreate\s+(unique\s+)?index\b|\balter\s+table\b|\bcreate\s+table\b|\blimit\s+\d+|\boffset\s+\d+/i,
    // TS/JS: ORMs, query builders, Supabase, fetch
    /\.(query|queryRaw|\$queryRaw|\$executeRaw|findMany|findFirst|findUnique|findOne|findAll|aggregate|groupBy|rpc)\s*\(|\.from\(\s*['"`]|\bfetch\s*\(|\.(range|limit|offset)\s*\(\s*\d/,
    // Python: DB-API, SQLAlchemy, Django
    /\.(execute|executemany|fetchall|fetchone|fetchmany)\s*\(|\bsession\.(query|execute|scalars)\s*\(|\.objects\.(filter|all|get|exclude|raw)\s*\(/,
    // Go: database/sql, sqlx, GORM on a db/tx/conn value
    /\.(Query|QueryRow|QueryContext|QueryRowContext|Exec|ExecContext)\s*\(|\b(db|tx|conn)\.(Get|Select|Find|First|Where)\s*\(|\brows\.Next\s*\(/,
];
/**
 * Reads and writes in the languages whose query APIs share words with ordinary code (Ruby's `where` and `order` take no
 * parentheses, a Java repository is an interface): each is looked for in that language's own files only.
 */
const BY_LANGUAGE: Array<{ files: RegExp; reads: RegExp; writes: RegExp }> = [
    // Ruby: Active Record
    {
        files: /\.(rb|rake|erb)$/i,
        reads: /\.(where|find_by!?|find_by_sql|find_each|find_in_batches|in_batches|pluck|joins|left_joins|left_outer_joins|eager_load|preload|exists\?)(?![\w?!])|\.(includes|order|limit|offset)\s*\(|\b[A-Z]\w*[a-z]\w*\.(find|all|count)(?![\w?!])/,
        writes: /\.(save|create|update|destroy)!|\.(insert_all|upsert_all|update_all|delete_all|destroy_all|update_columns?|find_or_create_by|touch)(?![\w?])|\b[A-Z]\w*[a-z]\w*\.(create|insert)(?![\w?])/,
    },
    // Java, Kotlin, Scala: Spring Data, JPA, JDBC, Exposed
    {
        files: /\.(java|kts?|scala|groovy)$/i,
        reads: /\b\w*([Rr]epository|[Rr]epositories|[Rr]epo|[Dd]ao|DAO)\.(find|get|query|read|search|count|exists|stream|select)\w*\s*\(|\bfind(All|First|Top|One)?By[A-Z]\w*\s*\(|\.(createQuery|createNativeQuery|createNamedQuery|getResultList|getSingleResult|queryForObject|queryForList|queryForMap|executeQuery|selectAll)\s*\(|@Query\s*\(/,
        writes: /\b\w*([Rr]epository|[Rr]epositories|[Rr]epo|[Dd]ao|DAO)\.(save|delete|insert|update)\w*\s*\(|\b(em|entityManager|session)\.(persist|merge|remove)\s*\(|\.(executeUpdate|batchUpdate)\s*\(/,
    },
    // C#: Entity Framework, Dapper, ADO.NET
    {
        files: /\.cs$/i,
        reads: /\.(ToListAsync|ToArrayAsync|ToDictionaryAsync|FirstAsync|FirstOrDefaultAsync|SingleAsync|SingleOrDefaultAsync|AnyAsync|CountAsync|FindAsync|AsNoTracking|FromSql\w*|ExecuteReader(Async)?|ExecuteScalar(Async)?|Query(First|Single)?(OrDefault)?Async)\s*(<[^>]*>)?\s*\(/,
        writes: /\.(SaveChanges(Async)?|ExecuteUpdate(Async)?|ExecuteDelete(Async)?|ExecuteNonQuery(Async)?|BulkInsert\w*)\s*\(/,
    },
    // PHP: Eloquent, Doctrine, PDO
    {
        files: /\.php$/i,
        reads: /\b(?!Arr::|Str::|Http::|Cache::|Collection::)[A-Z]\w*::(where\w*|find|findOrFail|findMany|firstWhere|with|query|select|table)\s*\(|->(findBy\w*|findOneBy\w*|findAll|createQueryBuilder|createQuery|getResult|getOneOrNullResult|fetchAll\w*|fetchAssoc\w*|fetchOne|paginate|where|whereIn|join|leftJoin)\s*\(/,
        writes: /\b[A-Z]\w*::(create|insert|upsert|updateOrCreate|firstOrCreate|destroy)\s*\(|->(persist|flush|save|saveMany|updateOrCreate|insert|upsert)\s*\(/,
    },
    // Rust: sqlx, Diesel, SeaORM
    {
        files: /\.rs$/i,
        reads: /\bsqlx::query\w*!?|\bdiesel::sql_query\b|\.(fetch_all|fetch_one|fetch_optional|get_results|get_result)\s*(::<|\()|\.(load|first)\s*::<|\bfind_by_id\s*\(/,
        writes: /\bdiesel::(insert_into|update|delete)\b|\.(insert_into|exec_with_returning)\s*\(/,
    },
    // Elixir: Ecto
    {
        files: /\.exs?$/i,
        reads: /\bRepo\.(all|get|get!|get_by|get_by!|one|one!|stream|aggregate|exists\?|preload)(?![\w?!])/,
        writes: /\bRepo\.(insert|update|delete)(_all|_or_update)?!?(?![\w?])/,
    },
];
const readsData = (file: string, line: string) => READS.some(pattern => pattern.test(line)) || BY_LANGUAGE.some(l => l.files.test(file) && l.reads.test(line));
const writesData = (file: string, line: string) => WRITES.test(line) || BY_LANGUAGE.some(l => l.files.test(file) && l.writes.test(line));
/** A loop, and an await within the next few lines of it: one read per turn. */
const LOOP = /\b(for|while)\b\s*[(\w]|\.(forEach|map|flatMap|reduce)\s*\(\s*async\b|\basync\s+for\b/;
const AWAIT = /\bawait\b/;
const LOOP_REACH = 3;
/** The diff's hunks, each with its file header. */
export function parseHunks(diff: string): Hunk[] {
    const hunks: Hunk[] = [];
    for (const block of diff.split(/^(?=diff --git )/m)) {
        const file = /^diff --git a\/.+? b\/(.+)$/m.exec(block)?.[1];
        if (!file) continue;
        const headerEnd = block.search(/^@@/m);
        const header = headerEnd >= 0 ? block.slice(0, headerEnd) : block;
        const newFile = /^new file mode|^--- \/dev\/null$/m.test(header);
        const bodies = headerEnd >= 0 ? block.slice(headerEnd).split(/^(?=@@)/m) : [];
        for (const body of bodies) {
            const lines = body.split('\n');
            const added = lines.filter(l => l.startsWith('+') && !l.startsWith('+++')).map(l => l.slice(1));
            const removed = lines.filter(l => l.startsWith('-') && !l.startsWith('---')).map(l => l.slice(1));
            hunks.push({ file, text: `${header}${body}`, added, removed, newFile });
        }
    }
    return hunks;
}

/** Lines that write data, per language: an ORM or query builder's write, or SQL that changes rows. Not `map.set`. */
const WRITES = /\.(insert|insertMany|upsert|update|updateMany|delete|deleteMany|save|create|createMany|bulkCreate|bulk_create)\s*\(|\b(insert\s+into|update\s+[A-Za-z_"`.]+\s+set|delete\s+from)\b/i;

/**
 * Whether the change touches data: a read or a write in a query API, a migration, or an await inside a loop. The data
 * passes of the reviewer's instructions (read trace, journey) are asked for only then.
 */
export function touchesData(hunks: Hunk[]): boolean {
    return hunks.some(hunk => {
        if (skipped(hunk.file) || PROSE.test(hunk.file)) return false;
        const lines = [...hunk.added, ...hunk.removed];
        return MIGRATION.test(hunk.file) || lines.some(line => readsData(hunk.file, line) || writesData(hunk.file, line)) || awaitsInLoop(hunk.added);
    });
}

/** Whether a file is a migration or a schema (a change a cheaper model may miss the cost of). */
export function isMigration(file: string): boolean {
    return MIGRATION.test(file);
}

/** Whether no model reviews this file (SKIP). */
export function skipped(file: string): boolean {
    return SKIP.some(pattern => pattern.test(file));
}

function awaitsInLoop(lines: string[]): boolean {
    return lines.some((line, i) => LOOP.test(line) && lines.slice(i, i + LOOP_REACH + 1).some(l => AWAIT.test(l)));
}

/** Characters of the reviewable diff (no lockfiles or generated files) and its changed lines: what a review's cost is measured on. */
export function reviewable(hunks: Hunk[]): { chars: number; lines: number } {
    const kept = hunks.filter(h => !skipped(h.file));
    return { chars: kept.reduce((sum, h) => sum + h.text.length, 0), lines: kept.reduce((sum, h) => sum + h.added.length + h.removed.length, 0) };
}
