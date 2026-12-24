/**
 * Words that say nothing about a product: each is part of names in at least 15 of 24 public repositories of three
 * organizations (Sentry, Home Assistant, Zulip; December 2026). `content_type` or `max_rows` is in everyone's code, so a
 * name made of nothing else tells no two repositories anything about each other.
 */
const COMMON = new Set(`
access action active add added additional address after agent alias all allow allowed already and any api app apply
arg args array as assert async at attempt attr attribute auth auto available back bad bar base be before binary block
body bucket build by byte bytes cache cached call callback called calls can capture case change changed changes
channel char check child class clear client closed code color column command commit common complete component config
configure connect connection container contains content contents context convert copy count create created current
custom data date days db debug decode default defaults delay delete description details dict dir directory disable
disabled display do does done double down download duration element email empty enable enabled encode encoded end
ensure entries entry env equal err error errors event events example exception existing exists exit expect expected
extension external extra extract fail failed failure fake fallback feature fetch field fields file filename files
filter final find first flag flags for force format forward found frame frames free from full function generate
generated get global group groups handle handler has hash head header headers help host html http id identifier idle
ids if ignore image in include index info init initial initialize inline inner input insert install instance int
integration internal interval into invalid ip is issue item items join json key keys label large last latest legacy
length level limit line lines link links list listener literal load local location log login logs long lookup loop
low lower main make malformed manual many map mapping mark match matches matching max media memory merge message
messages meta metadata method min missing mock mode model module more move ms msg multi multiple my name names needs
nested network new next no node non none normalized not notification num number object of off offset ok old on once
one only open option options or origin original os other out output over override own package page parent parse
parsed part parts path paths pattern payload pending per period platform policy poll post pre prefix prepare present
previous print private process profile progress project prompt properties provider proxy public pull push query queue
random range rate raw read ready reason ref region register relative release remaining remote remove removed render
replace report request requests require required requires reset resolve resource response result retry return root
row rows run same sample schema scope screen script search second seconds secret section select self send server
service session set settings setup shared short should show signal simple single size skip small snapshot some sort
sorted source space span split src stack start started starts state stats status stop storage store stored str stream
string strip style sub success suffix supported sync system table tag tags target task temp template test text the
theme then this thread threshold time timeout timestamp title to token too top topic total trace tree trim try two
type types unique unknown unsupported up update updated upload upper url usage use user valid validate value values
version view wait web when width window with without word wrap write zero
`.trim().split(/\s+/));

/** The words a name is made of, lower case, whichever way they are joined. */
export const wordsOf = (name: string): string[] => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** Whether a name has a word of its own, one that is not in everyone's code. */
export function saysSomething(name: string): boolean {
    return wordsOf(name).some(word => word.length > 1 && !COMMON.has(word) && !COMMON.has(word.replace(/s$/, '')) && !/^v?\d+$/.test(word));
}
