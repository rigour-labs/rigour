/**
 * Pairs of findings two judges could write about one change, labelled by hand: one cause (one change to the code fixes
 * both) or two. All made up. They measure the rule that suggests which findings may share a cause (consensus.ts), so the
 * rule is never judged by the examples it was written from alone: add a pair here when a real review shows a new shape.
 */
import type { OpenItem } from '../verdict.js';

export interface FindingPair { name: string; language: string; oneCause: boolean; a: OpenItem; b: OpenItem }

let n = 0;
const at = (place: string, cls: string, issue: string, consequence: string, quote: string): OpenItem => {
    const [, file, line] = /^(.*):(\d+)$/.exec(place)!;
    return { id: `p${++n}`, kind: 'finding', class: cls, file, line: Number(line), issue, consequence, quote };
};
const pair = (language: string, name: string, oneCause: boolean, a: OpenItem, b: OpenItem): FindingPair => ({ name, language, oneCause, a, b });
const one = (language: string, name: string, a: OpenItem, b: OpenItem) => pair(language, name, true, a, b);
const two = (language: string, name: string, a: OpenItem, b: OpenItem) => pair(language, name, false, a, b);

export const FINDING_PAIRS: FindingPair[] = [
    // One place, one cause, said in like words.
    one('TypeScript', 'the lock, in like words',
        at('src/jobs/digest.ts:14', 'correctness', 'the rows are read before the lock is taken', 'two runs send the same digest', 'const rows = await readDue();'),
        at('src/jobs/digest.ts:14', 'correctness', 'the lock is taken only after the rows are read', 'two runs send the same digest twice', 'const rows = await readDue();')),
    one('Go', 'an unclosed body, in like words',
        at('fetch/client.go:31', 'correctness', 'the response body is never closed', 'each call leaks a connection', 'resp, err := c.http.Do(req)'),
        at('fetch/client.go:31', 'correctness', 'response body never closed after the call', 'a connection leaks on each call', 'resp, err := c.http.Do(req)')),
    one('Ruby', 'a missing scope, in like words',
        at('app/controllers/invoices_controller.rb:9', 'security', 'the invoice is loaded without the account scope', 'a user reads an invoice of another account', '@invoice = Invoice.find(params[:id])'),
        at('app/controllers/invoices_controller.rb:9', 'security', 'the invoice is loaded by id with no account scope', 'any user reads another account invoice', '@invoice = Invoice.find(params[:id])')),
    // One place, one cause, said in other words.
    one('Python', 'an unbounded window, said two ways',
        at('billing/report.py:22', 'production-cost', 'time window has no upper bound', 'reads every later charge', 'charges = Charge.objects.filter(at__gte=start)'),
        at('billing/report.py:23', 'correctness', 'charges made after the month closes are counted in it', 'a closed month changes its total', '.filter(at__gte=start)')),
    one('Java', 'a shared formatter, said two ways',
        at('src/main/java/shop/Dates.java:12', 'correctness', 'SimpleDateFormat is shared between threads', 'two requests at once print a wrong date', 'private static final SimpleDateFormat FORMAT = new SimpleDateFormat("yyyy-MM-dd");'),
        at('src/main/java/shop/Dates.java:16', 'correctness', 'format() mutates static state without synchronization', 'a corrupted day appears on invoices under load', 'return FORMAT.format(day);')),
    one('C#', 'a blocked task, said two ways',
        at('Services/MailService.cs:40', 'correctness', 'blocks on an async call', 'the request thread deadlocks', 'var sent = SendAsync(mail).Result;'),
        at('Services/MailService.cs:40', 'production-cost', '`.Result` holds a pool thread for the whole send', 'throughput collapses under load', 'var sent = SendAsync(mail).Result;')),
    one('PHP', 'an unescaped name, said two ways',
        at('templates/profile.php:18', 'security', 'the display name is echoed raw', 'a script in it runs for every visitor', '<h1><?= $user->name ?></h1>'),
        at('templates/profile.php:18', 'security', 'missing htmlspecialchars', 'stored XSS', '<?= $user->name ?>')),
    one('TypeScript', 'the same bug at two far lines of one file',
        at('src/cart.ts:12', 'correctness', '`roundPrice` rounds each line before the sum', 'the total is off by a cent', 'return Math.round(price * qty);'),
        at('src/cart.ts:88', 'correctness', 'the total sums values `roundPrice` already rounded', 'the total differs from the invoice by a cent', 'total += roundPrice(line.price, line.qty);')),
    // One cause seen from two files.
    one('TypeScript', 'an event key, seen by its writer and its reader',
        at('src/events/key.ts:8', 'correctness', '`eventKey` is built from updated_at, which changes when a user edits', 'the edited row is sent as a new event', 'return `${row.id}:${row.updated_at}`;'),
        at('src/mail/send.ts:41', 'correctness', 'the dedupe on `eventKey` misses a row edited after the first send', 'the customer gets the mail twice', 'if (await seen(eventKey(row))) return;')),
    one('Python', 'a helper that returns None, seen by its caller',
        at('app/users.py:30', 'correctness', '`find_user` returns None for a deleted user instead of raising', 'callers read a field of None', 'return rows[0] if rows else None'),
        at('app/views/profile.py:17', 'correctness', 'the result of `find_user` is used without a None check', 'a deleted user crashes the profile page', 'name = find_user(user_id).name')),
    one('Go', 'a context dropped, seen from the handler',
        at('store/orders.go:52', 'correctness', '`LoadOrders` ignores the context it is given', 'a cancelled request keeps its query running', 'rows, err := s.db.Query(q, id)'),
        at('api/orders.go:19', 'production-cost', 'a client that hangs up leaves the query of `LoadOrders` running', 'the pool runs out of connections', 'orders, err := s.store.LoadOrders(r.Context(), id)')),
    one('Rust', 'a limit lost between the parser and its use',
        at('src/args.rs:27', 'correctness', 'page_limit is parsed as an optional value and its default is lost', 'a request without it reads every row', 'let page_limit = query.get("limit").and_then(|v| v.parse().ok());'),
        at('src/list.rs:63', 'production-cost', 'the query runs with no LIMIT when page_limit is None', 'every row is read into memory', 'if let Some(n) = page_limit { sql.push_str(&format!(" LIMIT {n}")); }')),
    one('Kotlin', 'a wrong zone, seen in two screens',
        at('app/src/main/kotlin/Clock.kt:11', 'correctness', '`dayOf` uses the zone of the server', 'an evening order lands on the next day', 'fun dayOf(at: Instant) = at.atZone(ZoneId.systemDefault()).toLocalDate()'),
        at('app/src/main/kotlin/OrdersScreen.kt:44', 'correctness', 'orders placed in the evening are listed under the next day', 'the user sees a wrong date', 'groupBy { dayOf(it.placedAt) }')),
    one('SQL and TypeScript', 'a column rename the code did not follow',
        at('db/migrations/0042_rename.sql:3', 'correctness', 'renames state to status while the running code still selects state', 'every read fails during the deploy', 'ALTER TABLE orders RENAME COLUMN state TO status;'),
        at('src/orders/repo.ts:25', 'correctness', 'selects a column the migration renames', 'every read fails once it runs', 'select id, state from orders')),
    one('Swift', 'a cause named in no shared word',
        at('Sources/Cache.swift:20', 'correctness', 'entries never expire', 'memory grows until the app is killed', 'store[key] = value'),
        at('Sources/FeedView.swift:71', 'correctness', 'pull to refresh keeps showing yesterday', 'a user never sees new posts', 'posts = cache.get(feedId) ?? load()')),

    // One line, two bugs.
    two('TypeScript', 'two bugs on one line, same class, one word shared',
        at('src/checkout.ts:33', 'correctness', 'the discount is applied after tax', 'the customer is charged tax on money not paid', 'const total = withTax(cart) - discount(cart);'),
        at('src/checkout.ts:33', 'correctness', 'an empty cart gives a negative total', 'a refund is issued for nothing', 'const total = withTax(cart) - discount(cart);')),
    two('Python', 'two bugs in one query, same class',
        at('jobs/cleanup.py:15', 'correctness', 'deletes rows of every tenant', 'one tenant loses the drafts of another', 'Draft.objects.filter(updated_at__lt=cutoff).delete()'),
        at('jobs/cleanup.py:15', 'correctness', 'the cutoff is compared in local time', 'drafts are deleted an hour early in summer', 'Draft.objects.filter(updated_at__lt=cutoff).delete()')),
    two('Go', 'two bugs on one line, a few words shared',
        at('worker/pool.go:27', 'correctness', 'the worker writes to a closed channel when the pool stops', 'the process panics', 'go func() { out <- run(job) }()'),
        at('worker/pool.go:27', 'correctness', 'the worker starts a goroutine for every job with no limit', 'the process runs out of memory', 'go func() { out <- run(job) }()')),
    two('Java', 'two bugs on one line, another class each',
        at('src/main/java/shop/Login.java:21', 'security', 'the password is written to the log', 'anyone who reads logs can sign in', 'log.info("login {} {}", user, password);'),
        at('src/main/java/shop/Login.java:21', 'production-cost', 'logs at info level on every request', 'the log volume grows with traffic', 'log.info("login {} {}", user, password);')),
    two('Ruby', 'two missing checks on one line',
        at('app/models/transfer.rb:12', 'correctness', 'the amount is not checked to be positive', 'a negative transfer takes money from the receiver', 'to.credit!(amount); from.debit!(amount)'),
        at('app/models/transfer.rb:12', 'correctness', 'the two writes are not in one transaction', 'a crash between them creates money', 'to.credit!(amount); from.debit!(amount)')),
    two('C#', 'two arguments of one call',
        at('Api/SearchController.cs:18', 'correctness', '`pageSize` is not checked before the query', 'a request with a bad value fails with a 500', 'return await Search(text, pageSize, sortBy);'),
        at('Api/SearchController.cs:18', 'correctness', '`sortBy` is not checked before the query', 'a request with a bad value fails with a 500', 'return await Search(text, pageSize, sortBy);')),
    two('Rust', 'two bugs in one expression',
        at('src/ring.rs:48', 'correctness', 'the index overflows when head reaches usize::MAX', 'the buffer panics after a long run', 'let slot = &mut self.buf[(self.head + 1) % self.len];'),
        at('src/ring.rs:48', 'correctness', 'divides by zero when the buffer was created empty', 'the first push panics', 'let slot = &mut self.buf[(self.head + 1) % self.len];')),
    // Near each other, in like words, two bugs.
    two('TypeScript', 'two reads side by side, each unbounded',
        at('src/board.ts:10', 'production-cost', 'the read of rows is unbounded', 'rows read grow with the board', 'const rows = await db.rows.findMany();'),
        at('src/board.ts:12', 'production-cost', 'the read of cards is unbounded', 'cards read grow with the board', 'const cards = await db.cards.findMany();')),
    two('Python', 'two handlers with the same gap',
        at('api/teams.py:40', 'security', '`delete_team` does not check the caller is an admin', 'any member deletes the team', 'def delete_team(request, team_id):'),
        at('api/teams.py:44', 'security', '`rename_team` does not check the caller is an admin', 'any member renames the team', 'def rename_team(request, team_id):')),
    two('PHP', 'two conditions, one line apart',
        at('src/Coupon.php:14', 'correctness', 'an expired coupon is accepted on its last day', 'a customer pays less than owed', 'if ($coupon->endsAt < $today) return false;'),
        at('src/Coupon.php:15', 'correctness', 'a coupon already used is accepted again', 'a customer pays less than owed', 'if ($coupon->uses > $coupon->max) return false;')),
    // Two files, two bugs.
    two('TypeScript', 'the same gap in two unrelated clients',
        at('src/clients/mail.ts:12', 'correctness', 'the call has no timeout', 'a slow mail provider holds the request', 'await fetch(MAIL_URL, { method: "POST", body });'),
        at('src/clients/geo.ts:30', 'correctness', 'the call has no timeout', 'a slow map provider holds the page', 'const res = await fetch(`${GEO_URL}?q=${q}`);')),
    two('Go', 'two bugs around one function, in two files',
        at('store/users.go:18', 'production-cost', '`LoadUser` reads every column', 'a large avatar is read on each call', 'SELECT * FROM users WHERE id = $1'),
        at('api/admin.go:55', 'security', 'the admin page shows the result of `LoadUser` with its password hash', 'a hash leaks into the page', 'render(w, s.LoadUser(id))')),
    two('Java', 'unrelated bugs in two files',
        at('src/main/java/shop/Cart.java:30', 'correctness', 'the quantity can go below zero', 'a cart has a negative price', 'item.quantity--;'),
        at('src/main/java/shop/Mailer.java:12', 'correctness', 'the subject keeps a line break the user typed', 'a user adds headers to the mail', 'message.setSubject(title);')),
    two('Kotlin', 'the same consequence in two files',
        at('app/src/main/kotlin/Sync.kt:20', 'correctness', 'the retry has no idempotency key', 'the order is created twice', 'retry(3) { api.createOrder(order) }'),
        at('app/src/main/kotlin/CheckoutButton.kt:33', 'correctness', 'the button stays enabled while the request runs', 'the order is created twice', 'Button(onClick = { viewModel.submit() })')),
];
