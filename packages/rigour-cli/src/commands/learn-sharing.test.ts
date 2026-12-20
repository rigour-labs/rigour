import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { rulesSharing } from './learn-sharing.js';

let repo: string;

beforeEach(() => {
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'learn-sharing-')));
    execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe('rigour learn, on where its rules go', () => {
    const rule = '.rigour/rules/r.json';

    it('in a personal setup, says the rules stay on this machine and how to share them', () => {
        fs.mkdirSync(path.join(repo, '.git', 'info'), { recursive: true });
        fs.appendFileSync(path.join(repo, '.git', 'info', 'exclude'), '.rigour/\n');
        const said = rulesSharing(repo, rule);
        expect(said).toContain('on this machine only');
        expect(said).toContain('git add -f .rigour/rules');
        expect(said).toContain('rigour setup --team');
        expect(said).not.toMatch(/commit them;/);
    });

    it('in a team setup, says to review and commit them', () => {
        fs.writeFileSync(path.join(repo, '.gitignore'), '.rigour/*\n!.rigour/rules/\n');
        expect(rulesSharing(repo, rule)).toBe('Review the rules in .rigour/rules/ and commit them; the semantic-bugs gate runs them.');
    });

    it("under a team .gitignore from before rules were shared, says how to let git see them", () => {
        fs.writeFileSync(path.join(repo, '.gitignore'), '.rigour/*\n!.rigour/dismissed.json\n');
        const said = rulesSharing(repo, rule);
        expect(said).toContain('on this machine only');
        expect(said).toContain('add !.rigour/rules/ to .gitignore');
        expect(said).not.toContain('rigour setup --team');
    });
});
