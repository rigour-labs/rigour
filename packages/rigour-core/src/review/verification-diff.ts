/** Decode the byte escapes Git uses around paths with non-ASCII characters, tabs or quotes. */
export function diffPath(header: string, prefix: string): string {
    let value = header.split('\t')[0];
    if (value.startsWith('"') && value.endsWith('"')) {
        const bytes = value.slice(1, -1).replace(/\\([0-7]{3}|[abfnrtv"\\])/g, (_, escape: string) => {
            const single: Record<string, string> = { a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' };
            return escape.length === 3 ? String.fromCharCode(parseInt(escape, 8)) : single[escape] ?? escape;
        });
        value = Buffer.from(bytes, 'latin1').toString('utf8');
    }
    return value.startsWith(prefix) ? value.slice(prefix.length) : '';
}

/** Apply a Git text patch in memory. A truncated patch or mismatching context cannot establish a comparison. */
export function candidateText(base: string, patch: string): string | undefined {
    const old = base.match(/[^\n]*\n|[^\n]+$/g) ?? [];
    const out: string[] = [];
    let cursor = 0;
    for (const hunk of patch.split(/^@@ /m).slice(1)) {
        const [header, ...lines] = hunk.split('\n');
        const range = /^-(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(header);
        if (!range) return undefined;
        const oldCount = Number(range[2] ?? 1), newCount = Number(range[4] ?? 1);
        const start = Number(range[1]) - (oldCount ? 1 : 0);
        if (start < cursor || start > old.length) return undefined;
        for (; cursor < start; cursor++) out.push(old[cursor]);
        if (out.length !== Number(range[3]) - (newCount ? 1 : 0)) return undefined;
        const before = cursor, after = out.length;
        for (const [i, line] of lines.entries()) {
            if (!line || line.startsWith('\\')) continue;
            if (![' ', '-', '+'].includes(line[0])) return undefined;
            const content = line.slice(1) + (lines[i + 1]?.startsWith('\\') ? '' : '\n');
            if (line[0] !== '+' && old[cursor++] !== content) return undefined;
            if (line[0] !== '-') out.push(content);
        }
        if (cursor - before !== oldCount || out.length - after !== newCount) return undefined;
    }
    return out.concat(old.slice(cursor)).join('');
}
