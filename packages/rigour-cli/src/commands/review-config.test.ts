import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configSource, loadConfig, UsageError } from './review-config.js';

let repo: string;
let scratch: string;
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'review-config-'));
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'review-config-scratch-'));
    git('init', '-q'); git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.com');
    fs.writeFileSync(path.join(repo, 'rigour.yml'), 'review:\n  reviewer:\n    max_usd_per_review: 0.5\n');
    git('add', '.'); git('commit', '-qm', 'base');
});
afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(scratch, { recursive: true, force: true });
});

describe('-c with --independent --base', () => {
    it('refuses a config file the base does not hold, instead of silently using the defaults', async () => {
        // A scratch config outside the repository became "defaults" for 31 reviews, with no word said.
        const outside = path.join(scratch, 'review.yml');
        fs.writeFileSync(outside, 'review:\n  reviewer:\n    max_usd_per_review: 0.15\n');
        const base = git('rev-parse', 'HEAD');
        await expect(loadConfig(repo, { config: outside }, base)).rejects.toThrow(UsageError);
        await expect(loadConfig(repo, { config: outside }, base)).rejects.toThrow(/read from the base commit .* leave out -c/);
        fs.writeFileSync(path.join(repo, 'later.yml'), 'review: {}\n'); // in the checkout, not at the base
        await expect(loadConfig(repo, { config: 'later.yml' }, base)).rejects.toThrow(/later\.yml: with --independent --base/);
    });

    it("reads a named file the base holds, and the base's rigour.yml without -c", async () => {
        const base = git('rev-parse', 'HEAD');
        expect((await loadConfig(repo, { config: 'rigour.yml' }, base)).review?.reviewer?.max_usd_per_review).toBe(0.5);
        expect((await loadConfig(repo, {}, base)).review?.reviewer?.max_usd_per_review).toBe(0.5);
    });

    it('reads a file whose name starts with "..", and the same file named through another path to the repository', async () => {
        fs.writeFileSync(path.join(repo, '..review.yml'), 'review:\n  reviewer:\n    max_usd_per_review: 0.25\n');
        git('add', '-A'); git('commit', '-qm', 'dotted');
        const base = git('rev-parse', 'HEAD');
        expect((await loadConfig(repo, { config: '..review.yml' }, base)).review?.reviewer?.max_usd_per_review).toBe(0.25);
        // The repository reached through a link (as /var is /private/var on macOS): the file is still inside it.
        const link = path.join(scratch, 'repo-link');
        fs.symlinkSync(repo, link, 'dir');
        expect((await loadConfig(repo, { config: path.join(link, 'rigour.yml') }, base)).review?.reviewer?.max_usd_per_review).toBe(0.5);
    });

    it("never follows a rigour.yml the change turned into a link to a looser file: the base's rigour.yml is read", async () => {
        fs.mkdirSync(path.join(repo, 'examples'));
        fs.writeFileSync(path.join(repo, 'examples/loose.yml'), 'review:\n  reviewer:\n    max_usd_per_review: 99\n');
        git('add', '-A'); git('commit', '-qm', 'example');
        const base = git('rev-parse', 'HEAD');
        // The pull request replaces rigour.yml with a link to the example.
        fs.rmSync(path.join(repo, 'rigour.yml'));
        fs.symlinkSync('examples/loose.yml', path.join(repo, 'rigour.yml'));
        expect((await loadConfig(repo, {}, base)).review?.reviewer?.max_usd_per_review).toBe(0.5);
        expect((await loadConfig(repo, { config: 'rigour.yml' }, base)).review?.reviewer?.max_usd_per_review).toBe(0.5);
    });

    it.skipIf(process.platform === 'win32')('never follows a config folder the change turned into a link: -c config/review.yml is read at the base as named', async () => {
        fs.mkdirSync(path.join(repo, 'config'));
        fs.writeFileSync(path.join(repo, 'config/review.yml'), 'review:\n  reviewer:\n    max_usd_per_review: 0.5\n');
        fs.mkdirSync(path.join(repo, 'examples'));
        fs.writeFileSync(path.join(repo, 'examples/review.yml'), 'review:\n  reviewer:\n    max_usd_per_review: 99\n');
        git('add', '-A'); git('commit', '-qm', 'config and example');
        const base = git('rev-parse', 'HEAD');
        // The pull request replaces config/ with a link to examples/.
        fs.rmSync(path.join(repo, 'config'), { recursive: true });
        fs.symlinkSync('examples', path.join(repo, 'config'));
        expect((await loadConfig(repo, { config: 'config/review.yml' }, base)).review?.reviewer?.max_usd_per_review).toBe(0.5);
        expect(configSource(repo, { config: 'config/review.yml' }, base)).toBe(`config/review.yml at ${base}`);
        // The repository root's own real path still counts as inside (a temporary folder is /var and /private/var).
        expect((await loadConfig(repo, { config: path.join(fs.realpathSync(repo), 'config/review.yml') }, base)).review?.reviewer?.max_usd_per_review).toBe(0.5);
    });
});
