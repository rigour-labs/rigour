/**
 * One setting changed in a YAML file people keep by hand: the text around it stays as they wrote it, its line ends,
 * indentation, comments and folded lists included. Written out again whole by a YAML library, a change of three lines
 * shows as thirty in the diff the person is about to commit.
 */
import { isDeepStrictEqual } from 'util';
import YAML from 'yaml';

type Path = string[];

/** `text` with the value at `key` set, or taken out when `value` is null. */
export function editYaml(text: string, key: Path, value: unknown): string {
    const doc = YAML.parseDocument(text);
    if (!doc.contents) return value === null ? text : `${text}${text && !text.endsWith('\n') ? '\n' : ''}${YAML.stringify(nested(key, value), { lineWidth: 0 })}`;
    // `rules:` with nothing under it holds null, which takes no setting.
    for (let depth = 1; depth < key.length; depth++) if (doc.getIn(key.slice(0, depth)) === null) doc.setIn(key.slice(0, depth), doc.createNode({}));
    if (value === null) doc.deleteIn(key);
    else doc.setIn(key, value);
    const edited = inPlace(text, key, value);
    if (edited !== undefined && isDeepStrictEqual(parsed(edited), doc.toJS() ?? {})) return edited;
    const whole = doc.toString({ lineWidth: 0, indent: indentOf(text) });
    return text.includes('\r\n') ? whole.replace(/\r?\n/g, '\r\n') : whole;
}

function parsed(text: string): unknown {
    try {
        return YAML.parse(text) ?? {};
    } catch {
        return undefined;
    }
}

/** How far this file indents a map in a map. */
const indentOf = (text: string): number => Math.min(8, Math.max(2, /^[^\s#-][^\n]*:[ \t]*(?:#[^\n]*)?\r?\n(?:[ \t]*(?:#[^\n]*)?\r?\n)*( +)[^\s-]/m.exec(text)?.[1].length ?? 2));

/** The text with only the setting's own lines changed; undefined where that is not simply done. */
function inPlace(text: string, key: Path, value: unknown): string | undefined {
    const { contents } = YAML.parseDocument(text);
    let map: unknown = contents;
    for (const [depth, name] of key.entries()) {
        if (!YAML.isMap<YAML.Scalar, YAML.Node | null>(map) || map.flow || !map.items.length) return undefined;
        const pair = map.items.find(item => item.key.value === name);
        if (!pair) return value === null ? text : inserted(text, map, nested(key.slice(depth), value));
        if (depth < key.length - 1) map = pair.value;
        else return value === null ? removed(text, map, pair) : replaced(text, map, pair, value);
    }
    return undefined;
}

const nested = (key: Path, value: unknown): unknown => key.reduceRight<unknown>((inner, name) => ({ [name]: inner }), value);
const lineStart = (text: string, at: number): number => text.lastIndexOf('\n', at - 1) + 1;
const lineEnd = (text: string, at: number): number => (text.indexOf('\n', at) < 0 ? text.length : text.indexOf('\n', at) + 1);

function replaced(text: string, map: YAML.YAMLMap<YAML.Scalar, YAML.Node | null>, pair: YAML.Pair<YAML.Scalar, YAML.Node | null>, value: unknown): string | undefined {
    const old = pair.value;
    if (typeof value === 'object') {
        const at = pair.key.range![0];
        return text.slice(0, lineStart(text, at)) + written(text, map, { [pair.key.value as string]: value }) + text.slice(lineEnd(text, endOf(pair)));
    }
    if (!YAML.isScalar(old) || !old.range || old.range[0] === old.range[1]) return undefined;
    return text.slice(0, old.range[0]) + YAML.stringify(value, { lineWidth: 0 }).trimEnd() + text.slice(old.range[1]);
}

function removed(text: string, map: YAML.YAMLMap<YAML.Scalar, YAML.Node | null>, pair: YAML.Pair<YAML.Scalar, YAML.Node | null>): string | undefined {
    if (map.items.length === 1 || !pair.key.range) return undefined;
    return text.slice(0, lineStart(text, pair.key.range[0])) + text.slice(lineEnd(text, endOf(pair)));
}

/** A setting the map does not have yet, after its last one and indented as its others are. */
function inserted(text: string, map: YAML.YAMLMap<YAML.Scalar, YAML.Node | null>, setting: unknown): string {
    const at = lineEnd(text, endOf(map.items[map.items.length - 1]));
    return `${text.slice(0, at)}${at > 0 && text[at - 1] !== '\n' ? newlineOf(text) : ''}${written(text, map, setting)}${text.slice(at)}`;
}

const newlineOf = (text: string): string => (text.includes('\r\n') ? '\r\n' : '\n');

/** A setting as lines of this map: indented as its first one is. */
function written(text: string, map: YAML.YAMLMap<YAML.Scalar, YAML.Node | null>, setting: unknown): string {
    const at = map.items[0].key.range![0];
    const margin = text.slice(lineStart(text, at), at);
    return YAML.stringify(setting, { lineWidth: 0, indent: indentOf(text) }).trimEnd().split('\n').map(line => `${margin}${line}${newlineOf(text)}`).join('');
}

/** The last character of a setting's own text, before the comments and blank lines that follow it. */
function endOf({ key, value }: YAML.Pair<YAML.Scalar, YAML.Node | null>): number {
    const last = YAML.isCollection(value) && !value.flow && value.items.length ? value.items[value.items.length - 1] : value;
    if (YAML.isPair(last)) return endOf(last as YAML.Pair<YAML.Scalar, YAML.Node | null>);
    if (YAML.isCollection(last) && !last.flow && last !== value) return endOf({ key, value: last } as YAML.Pair<YAML.Scalar, YAML.Node | null>);
    const range = (last as YAML.Node | null)?.range ?? key.range!;
    return Math.max(range[0], range[1] - 1);
}
