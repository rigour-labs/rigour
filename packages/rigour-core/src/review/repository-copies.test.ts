import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDefaultIndexPath } from '../pattern-index/indexer.js';
import { ConfigSchema } from '../types/index.js';
import { reviewChange } from './review.js';

let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
};
const commit = () => { git('add', '-A'); git('commit', '-qm', 'x'); };
const config = ConfigSchema.parse({ version: 1 });
const review = async (settings = config) => {
    const result = await reviewChange({ cwd: repo, config: settings, record: false });
    const copies = (list: typeof result.findings) => list.filter(f => f.id === 'duplicate-function');
    return { notes: copies(result.advisory).map(f => f.details), blocking: copies(result.findings).length };
};

/** One helper in each language, `NAME` its name; `v1` and `v2` its variables. */
const HELPERS: Array<{ original: string; copy: string; text: string }> = [
    { original: 'src/money.ts', copy: 'src/receipt.ts', text: `/** Money. */\nexport function NAME(v1: number): string {\n    const v2 = Math.abs(v1);\n    const rest = String(v2 % 100).padStart(2, '0');\n    return \`\${v1 < 0 ? '-' : ''}$\${Math.floor(v2 / 100)}.\${rest}\`;\n}\n` },
    { original: 'app/money.py', copy: 'app/receipt.py', text: `def NAME(v1):\n    """Money."""\n    v2 = abs(v1)\n    rest = str(v2 % 100).zfill(2)\n    if v1 < 0:\n        return "-" + str(v2 // 100) + "." + rest\n    return str(v2 // 100) + "." + rest\n` },
    { original: 'pkg/money.go', copy: 'pkg/receipt.go', text: `package pkg\n\nfunc NAME(v1 int) string {\n\tv2 := abs(v1)\n\tif v1 < 0 {\n\t\treturn fmt.Sprintf("-%d.%02d", v2/100, v2%100)\n\t}\n\treturn fmt.Sprintf("%d.%02d", v2/100, v2%100)\n}\n` },
    { original: 'lib/money.rb', copy: 'lib/receipt.rb', text: `module Text\n  def NAME(v1)\n    v2 = v1.abs\n    rest = (v2 % 100).to_s.rjust(2, "0")\n    return "-#{v2 / 100}.#{rest}" if v1 < 0\n    "#{v2 / 100}.#{rest}"\n  end\nend\n` },
    { original: 'app/Money.php', copy: 'app/Receipt.php', text: `<?php\nclass Text\n{\n    public function NAME(int $v1): string\n    {\n        $v2 = abs($v1);\n        $rest = str_pad((string) ($v2 % 100), 2, '0', STR_PAD_LEFT);\n        return ($v1 < 0 ? '-' : '') . intdiv($v2, 100) . '.' . $rest;\n    }\n}\n` },
];
const named = (text: string, name: string, v1 = 'cents', v2 = 'whole') => text.replace(/NAME/g, name).replace(/v1/g, v1).replace(/v2/g, v2);

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'repository-copies-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    write('README.md', 'x\n');
    for (const { original, text } of HELPERS) write(original, named(text, 'formatMoney'));
    commit();
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe('a copy of code in a file the change never touched', () => {
    it.each(HELPERS)('is a note, never a block, word for word or with its variables renamed ($original)', async ({ original, copy, text }) => {
        write(copy, named(text, 'toDisplayPrice'));
        const same = await review();
        expect(same.blocking).toBe(0);
        expect(same.notes).toHaveLength(1);
        expect(same.notes[0]).toContain('`toDisplayPrice` has the same body as');
        expect(same.notes[0]).toContain(`\`${original}:`);
        write(copy, named(text, 'toDisplayPrice', 'amount', 'units'));
        expect((await review()).notes[0]).toContain('with its variables renamed');
        expect(fs.existsSync(getDefaultIndexPath(repo))).toBe(false); // reviewed without keeping an index
    });

    it('is said once for two copies the change adds, and blocks only where the team opted in', async () => {
        fs.rmSync(path.join(repo, 'pkg/money.go'));
        commit();
        const go = HELPERS[2].text;
        write('pkg/a.go', named(go, 'first'));
        write('pkg/b.go', named(go, 'second'));
        expect((await review()).notes).toEqual([expect.stringContaining('`second` has the same body as `func first(cents int) string` in `pkg/a.go:3`')]);
        expect((await review(ConfigSchema.parse({ version: 1, gates: { duplicate_functions: { block: true } } }))).blocking).toBe(1);
        expect((await review(ConfigSchema.parse({ version: 1, gates: { duplicate_functions: { enabled: false } } }))).notes).toEqual([]);
    });

    it('is not said of a function that moved or was edited, nor in a test, an example or a migration', async () => {
        const { text } = HELPERS[1];
        write('app/old.py', named(text, 'formatMoney', 'cents', 'units'));
        commit();
        // Moved to another file, beside a copy that was there before.
        fs.rmSync(path.join(repo, 'app/money.py'));
        write('app/shared/money.py', named(text, 'formatMoney'));
        expect((await review()).notes).toEqual([]);
        for (const file of ['tests/test_money.py', 'app/test_money.py', 'examples/money.py', 'app/migrations/0004_money.py']) write(file, named(text, 'again'));
        expect((await review()).notes).toEqual([]);
        // An edit inside one of two copies that were both there.
        git('checkout', '-q', '.');
        git('clean', '-qfd');
        write('app/old.py', named(text, 'formatMoney', 'cents', 'units').replace('zfill(2)', 'zfill(3)'));
        expect((await review()).notes).toEqual([]);
    });
});
