/**
 * Words programmers use for one thing: a task says "price" where the code says `formatMoney`. Each line is one idea;
 * a word may be in several. Only for picking what is worth a look, never for saying two things are the same.
 */
import { stems } from './words.js';

/** Words too plain to pick a rule or a note by, which in the name of a function say what it does. */
export const KEPT: ReadonlySet<string> = new Set(['file', 'files', 'update', 'updates', 'change', 'changes', 'add', 'adds', 'new', 'make', 'same', 'before', 'after', 'other']);

const IDEAS = `
fetch get load retrieve read find query lookup pull receive obtain
save store persist write put record export download
remove delete destroy drop clear erase discard purge strip trim chop cut uninstall
create build generate insert produce make add new
append push add prepend insert attach
edit modify patch set alter change update
replace substitute swap override
copy clone duplicate
move rename transfer relocate
money price amount currency cost cent fee payment total dollar charge
format show display render print present humanize readable text words
check validate verify ensure valid assert determine tell whether detect looks
compare equal same match identical diff
convert transform parse turn translate map serialize normalize
encode escape quote sanitize safe clean dangerous
decode unescape parse
send post dispatch emit publish notify deliver
subscribe listen watch observe
array list collection batch chunk group
enumerate iterate walk each all list
count sum total tally number
user person people member account customer profile visitor
team group organization org workspace
login signin auth authenticate authorize session credential
permission role access allow policy grant forbid
error exception failure fail throw
retry again attempt backoff repeat flaky
limit max maximum throttle rate cap exceed large
size large big length bytes
debounce delay wait typing keystroke idle
slug slugify friendly permalink url
csv spreadsheet excel xlsx export download
date time day calendar duration ago elapsed distance relative timestamp
file document attachment upload download blob
image picture photo avatar icon thumbnail
email mail message inbox
folder directory path dir
repo repository project
config settings options preferences configuration
enable disable toggle switch activate on
install setup register
connect disconnect link attach detach
start begin open launch run execute boot
stop end close cancel abort terminate finish
short shorten truncate abbreviate ellipsis clip fit
prefix leading start front before begin
suffix trailing last final after end finish
merge combine join concat
split divide partition separate
sort order rank
filter select exclude skip ignore
unique distinct deduplicate duplicate collapse
cache memoize remember
hash digest checksum
secret token key password credential
compress decompress zip unzip gzip deflate inflate
request payload body input
response answer reply result
query param parameter argument
route endpoint path operation
spinner progress loading indicator
version release upgrade update
page paginate cursor offset
schedule cron job task queue background later delay due
webhook callback hook
random uuid nanoid unique
identifier id uuid key
atomic partial half some
redirect moved location follow
nested deep dot dotted
markdown md
holiday vacation
language locale translation
wrap enclose
client browser agent
expect accept want prefer
timing constant safe
url uri link href address
number numeric integer
name title label
note comment remark
reason why cause
buffer byte bytes binary blob raw
string text
disk file filesystem
recursive nested deep sub subfolder
readdir folder directory list
filename file name
username user name
log record audit trace history
unlink detach disconnect
constraint foreign unique index
table model relation schema
column field attribute property
row record entry item element
related relation association relationship
transaction commit rollback
default fallback
optional missing null empty blank none
temporary expire expiry ttl signed
fast quick early eager prefetch preload
lazy late defer deferred
parallel concurrent worker thread process pool
sync synchronize refresh reload
state status
event telemetry analytics metric usage statistics
sign signed signature verify tamper
encrypt decrypt cipher
staff admin operator support
impersonate impersonation
hold reserve reserved lock book booking slot
busy free available availability
visitor browser client
clock hour time
round floor ceil
percent percentage ratio
average mean
color colour theme dark
width height dimension resize scale
trim whitespace blank space
upper lower case capitalize title camel snake
regex pattern glob
header headers
cookie session
middleware interceptor
plugin extension addon
module package dependency library
import require
command cli terminal console shell
server host serve
local locale
test spec
mock stub fake
example sample demo
`;

const byWord = new Map<string, Set<string>>();
for (const line of IDEAS.trim().split('\n')) {
    const idea = line.split(' ').map(word => [...stems(word, KEPT)][0] ?? word);
    for (const word of idea) byWord.set(word, new Set([...(byWord.get(word) ?? []), ...idea.filter(other => other !== word)]));
}

/** Other words for a stemmed word; none when it is in no idea. */
export function alsoSaid(word: string): ReadonlySet<string> {
    return byWord.get(word) ?? NONE;
}
const NONE: ReadonlySet<string> = new Set();
