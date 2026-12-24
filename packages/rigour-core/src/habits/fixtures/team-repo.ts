/** A committed throwaway repository to read habits from. */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const made: string[] = [];

export function teamRepo(files: Record<string, string>): string {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'habits-'));
    made.push(cwd);
    for (const [file, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
        fs.writeFileSync(path.join(cwd, file), text);
    }
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, stdio: 'ignore' });
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-qm', 'all');
    return cwd;
}

export function removeTeamRepos(): void {
    for (const cwd of made.splice(0)) fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

/** `count` files, each made by `make` from its number and a word that changes its name. */
export function many(count: number, make: (word: string, n: number) => [file: string, text: string]): Record<string, string> {
    return Object.fromEntries(Array.from({ length: count }, (_, n) => make(`${WORDS[n % WORDS.length]}${WORDS[Math.floor(n / WORDS.length)].toLowerCase()}`, n)));
}

const WORDS = ['Order', 'Invoice', 'Customer', 'Payment', 'Refund', 'Report', 'Vendor', 'Budget', 'Ledger', 'Tariff'];
