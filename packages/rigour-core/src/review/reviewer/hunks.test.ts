import { describe, expect, it } from 'vitest';
import { isMigration, parseHunks, reviewable, skipped, touchesData } from './hunks.js';

/** A diff adding `lines` to `file` (a new file when `fresh`), or removing them with `removed`. */
function diff(file: string, lines: string[], options: { fresh?: boolean; removed?: string[] } = {}): string {
    const header = `diff --git a/${file} b/${file}\n${options.fresh ? 'new file mode 100644\n--- /dev/null\n' : `--- a/${file}\n`}+++ b/${file}\n`;
    const body = [...(options.removed ?? []).map(l => `-${l}`), ...lines.map(l => `+${l}`)].join('\n');
    return `${header}@@ -1,${options.removed?.length ?? 0} +1,${lines.length} @@\n${body}\n`;
}
const touches = (d: string) => touchesData(parseHunks(d));

describe('what a diff touches', () => {
    it('sees reads in every language it knows, and migrations and indexes', () => {
        const reads: Array<[string, string]> = [
            ['src/a.ts', "const rows = await db.query('select id from orders where shop = $1', [shop]);"],
            ['src/b.js', 'const users = await prisma.user.findMany({ take: 50 });'],
            ['src/c.ts', 'const { data } = await supabase.from("lessons").select("id").range(0, 99);'],
            ['src/d.ts', 'for (const id of ids) { const row = await load(id); }'],
            ['app/e.py', 'rows = cursor.execute("SELECT * FROM orders WHERE id = %s", (order_id,))'],
            ['app/f.py', 'items = Order.objects.filter(shop=shop).all()'],
            ['svc/g.go', 'rows, err := db.QueryContext(ctx, "SELECT id FROM orders WHERE shop = $1", shop)'],
            ['db/h.sql', 'SELECT id FROM orders WHERE created_at > now() - interval \'1 day\';'],
            ['migrations/2026_10_09_add_index.sql', 'CREATE INDEX orders_shop_idx ON orders (shop);'],
            ['db/migrate/20261009_orders.rb', 'add_index :orders, :shop'],
            ['prisma/schema.prisma', '  @@index([shop])'],
        ];
        for (const [file, line] of reads) expect(touches(diff(file, [line])), file).toBe(true);
    });

    /** One read in each query API a language's own files are searched for. */
    const OTHER_READS: Array<[string, string]> = [
        ['app/models/a.rb', 'users = User.where(active: true).order(:id)'], ['app/b.rb', 'user = User.find_by email: email'], ['lib/tasks/c.rake', 'User.find_each { |u| u.touch }'], ['app/d.rb', 'names = team.members.pluck :name'],
        ['src/E.java', 'List<Owner> owners = ownerRepository.findByLastName(name);'], ['src/F.java', 'return em.createQuery(jpql, Owner.class).getResultList();'], ['src/G.java', 'Optional<Owner> owner = this.owners.findById(id);'],
        ['src/H.kt', 'val rows = Users.selectAll().where { Users.active eq true }'], ['src/I.scala', 'val user = userDao.getById(id)'],
        ['src/J.cs', 'var users = await _db.Users.Where(u => u.Active).ToListAsync();'], ['src/K.cs', 'var rows = await connection.QueryAsync<User>(sql);'],
        ['app/L.php', "$users = User::where('active', 1)->get();"], ['src/M.php', "$owner = $repository->findOneBy(['email' => $email]);"],
        ['src/n.rs', 'let users = sqlx::query_as::<_, User>(LIST).fetch_all(&pool).await?;'], ['src/o.rs', 'let rows = users.filter(active.eq(true)).load::<User>(conn)?;'],
        ['lib/p.ex', 'users = Repo.all(from u in User, where: u.active)'],
    ];

    it('reads the query APIs of Ruby, Java, Kotlin, Scala, C#, PHP, Rust and Elixir, in their own files', () => {
        for (const [file, line] of OTHER_READS) expect(touches(diff(file, [line])), `${file}: ${line}`).toBe(true);
    });

    it('sees a write in those languages', () => {
        const writes: Array<[string, string]> = [
            ['app/a.rb', 'order.update!(status: :paid)'], ['app/b.rb', 'Order.create status: :new'], ['src/C.java', 'ownerRepository.save(owner);'], ['src/D.kt', 'entityManager.persist(owner)'],
            ['src/E.cs', 'await _db.SaveChangesAsync();'], ['app/F.php', '$entityManager->flush();'], ['src/g.rs', 'diesel::insert_into(users).values(&new)'], ['lib/h.ex', 'Repo.insert!(changeset)'],
        ];
        for (const [file, line] of writes) expect(touches(diff(file, [line])), `${file}: ${line}`).toBe(true);
    });

    it('does not take ordinary code for data access, in those languages or for their words in another', () => {
        const quiet: Array<[string, string[]]> = [
            ['app/a.rb', ['total = items.select(&:paid?).sum(&:price)', 'first = names.find { |n| n.start_with?("a") }', 'return if roles.include?(:admin)', 'File.exist?(path)', 'config.where_clause = nil', 'order = Order.new']],
            ['src/B.java', ['Owner owner = owners.get(0);', 'String name = map.get("name");', 'byte b = buffer.findbyte(3);', 'int count = names.size();']],
            ['src/C.kt', ['val first = names.first { it.isNotEmpty() }', 'val total = items.count()']],
            ['src/D.cs', ['var active = users.Where(u => u.Active).ToList();', 'var first = names.FirstOrDefault();', 'await client.SendAsync(request);']],
            ['app/E.php', ["$first = Arr::where($items, fn ($i) => $i > 1);", '$name = $request->get("name");', '$now = Carbon::now();']],
            ['src/f.rs', ['let first = names.iter().find(|n| n.len() > 1);', 'let v = map.get(&key);', 'let cfg = Config::load(path)?;']],
            ['lib/g.ex', ['Enum.all?(list, &is_integer/1)', 'Map.get(opts, :limit)']],
            ['src/h.ts', ['router.where = null;', 'const o = list.order;', 'selection.includes(id);', 'Repo.all;']],
        ];
        for (const [file, lines] of quiet) for (const line of lines) expect(touches(diff(file, [line])), `${file}: ${line}`).toBe(false);
    });

    it('sees nothing in code that reads nothing, in each language', () => {
        const quiet: Array<[string, string[]]> = [
            ['src/a.ts', ['const first = items.find(i => i.id === id);', 'const all = Array.from(seen);', 'const kept = rows.filter(Boolean);', 'const v = cache.get(key);', 'const limit = 3;']],
            ['src/b.ts', ['for (const item of items) {', '  total += item.price;', '  count++;', '  seen.add(item.id);', '}', 'const result = await save(total);']],
            ['app/c.py', ['value = settings.get("timeout")', 'names = [u.name for u in users if u.active]']],
            ['svc/d.go', ['v := m.Get("key")', 'for _, x := range xs { total += x }']],
            ['src/e.ts', ["const label = 'Please select one option';"]],
        ];
        for (const [file, lines] of quiet) expect(touches(diff(file, lines)), file).toBe(false);
    });

    it('leaves every file with something to read to the model, in any language, tests and docs folders included', () => {
        const files: Array<[string, string]> = [
            ['src/parse.c', 'int n = len + 1;'], ['include/parse.h', 'int parse(char *s);'], ['scripts/deploy.sh', 'rm -rf "$DIR"'],
            ['Dockerfile', 'FROM node:22'], ['.github/workflows/ci.yml', 'run: npm test'], ['infra/main.tf', 'count = 2'],
            ['config/app.json', '"retries": 3'], ['src/a.test.ts', 'expect(total).toBe(3);'], ['src/gen/router.ts', 'export const route = 1;'],
            ['src/key-gen.ts', 'export const key = 1;'], ['packages/docs/src/build.ts', 'export const build = 1;'],
        ];
        for (const [file] of files) expect(skipped(file), file).toBe(false);
    });

    it('skips only lockfiles, snapshots, maps, minified bundles and files a generator marks as its own', () => {
        for (const file of ['pnpm-lock.yaml', 'go.sum', 'src/__snapshots__/a.test.ts.snap', 'dist/app.min.js', 'dist/app.js.map', 'src/__generated__/schema.ts', 'src/api.generated.ts', 'proto/order.pb.go', 'app/order_pb2.py']) expect(skipped(file), file).toBe(true);
    });

});

describe('what a review is measured on', () => {
    it('is the reviewable diff only, and a migration is known by its path', () => {
        const hunks = parseHunks(diff('src/a.ts', ['const x = 1;']) + diff('pnpm-lock.yaml', Array.from({ length: 500 }, (_, i) => `pkg${i}: 1`)));
        expect(reviewable(hunks).lines).toBe(1);
        expect(['migrations/1.sql', 'db/migrate/2.rb', 'prisma/schema.prisma', 'src/a.ts'].map(isMigration)).toEqual([true, true, true, false]);
    });
});

describe('whether a change touches data', () => {
    const hunk = (file: string, added: string[]) => parseHunks([`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, `@@ -1,1 +1,${added.length} @@`, ...added.map(l => `+${l}`)].join('\n'));
    it('says yes for a read, a write, a migration or an await in a loop, and no for plain code', () => {
        expect(touchesData(hunk('src/a.ts', ["const rows = await db.from('orders').select('id');"]))).toBe(true);
        expect(touchesData(hunk('src/a.py', ['session.add(order)', 'Order.objects.filter(id=1)']))).toBe(true);
        expect(touchesData(hunk('src/a.ts', ['await prisma.order.update({ where: { id } });']))).toBe(true);
        expect(touchesData(hunk('migrations/2026_add.sql', ['alter table orders add column x int;']))).toBe(true);
        expect(touchesData(hunk('src/a.ts', ['for (const id of ids) {', '  await load(id);', '}']))).toBe(true);
        expect(touchesData(hunk('src/a.ts', ['const cache = new Map();', 'cache.set(key, value);', 'return items.filter(Boolean);']))).toBe(false);
        expect(touchesData(hunk('docs/a.md', ['update orders set x = 1']))).toBe(false);
    });
});
