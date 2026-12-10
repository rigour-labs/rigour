import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigSchema } from '../../types/index.js';
import { runReviewer } from '../reviewer.js';
import { defaultExec } from './exec.js';
import { EMPTY_VERDICT, gitIn, installFakeJudges, makeRepo, type FakeJudges } from './__tests__/judge-fakes.js';
import { redactDeep, redactRun } from './redact.js';
import { VerdictStore } from './store.js';

/** Synthetic credentials in the shapes the scanner knows, built at run time so no literal sits in the source. */
const TOKEN = ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('_');
const KEY = ['-----BEGIN OPENSSH PRIVATE KEY-----', 'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ', '-----END OPENSSH PRIVATE KEY-----'].join('\n');

describe("redacting a judge's output", () => {
    it('replaces each secret with its kind, keeps the JSON parsing, a private key to its END line, and nothing else changes', () => {
        const answer = JSON.stringify({ findings: [{ quote: `token = "${TOKEN}"` }, { quote: '[1, 2]' }] });
        const run = redactRun({ exitCode: 0, stdout: [JSON.stringify({ type: 'result', result: answer }), 'plain', KEY, 'after'].join('\n'), stderr: `failed on ${TOKEN}` });
        const out = { text: run.stdout, count: run.redacted };
        expect(out.count).toBe(3); // two in the output, one in the errors
        expect(run.stderr).toBe('failed on [redacted: github_token]');
        expect(out.text).not.toContain(TOKEN);
        expect(out.text).not.toContain('b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ');
        const result = JSON.parse(JSON.parse(out.text.split('\n')[0]).result);
        expect(result.findings[0].quote).toBe('token = "[redacted: github_token]"');
        expect(result.findings[1].quote).toBe('[1, 2]'); // a quote that looks like JSON is untouched
        expect(out.text.split('\n').slice(1)).toEqual(['plain', '[redacted: private_key]', 'after']);
        const clean = '{"a": 1}\nno secrets here';
        expect(redactRun({ stdout: clean, stderr: '' })).toEqual({ stdout: clean, stderr: '', redacted: 0 });
    });
});

describe("a judge's own login key, printed bare", () => {
    it('is redacted by its value: a kept login variable, and the codex provider env_key its config names', () => {
        const saved = { ...process.env };
        const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-'));
        fs.writeFileSync(path.join(codexHome, 'config.toml'), 'model_provider = "gateway"\n[model_providers.gateway]\nbase_url = "https://llm-gateway.internal/v1"\nenv_key = "GATEWAY_KEY"\n');
        Object.assign(process.env, { ANTHROPIC_AUTH_TOKEN: 'plain-gateway-value-1', GATEWAY_KEY: 'provider-value-22', CODEX_HOME: codexHome });
        try {
            const run = redactRun({ stdout: 'saw plain-gateway-value-1 and provider-value-22', stderr: '' });
            expect(run.stdout).toBe('saw [redacted: reviewer_login] and [redacted: reviewer_login]');
            expect(redactDeep({ quote: 'x provider-value-22' }).value).toEqual({ quote: 'x [redacted: reviewer_login]' });
        } finally {
            for (const name of ['ANTHROPIC_AUTH_TOKEN', 'GATEWAY_KEY', 'CODEX_HOME']) if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name];
            fs.rmSync(codexHome, { recursive: true, force: true });
        }
    });
});

describe("a kept login key, from the judge's own Codex home and in other encodings", () => {
    const made: string[] = [];
    afterEach(() => { vi.unstubAllEnvs(); for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

    it("reads the provider env_key from the Codex home a profile gives the judge, the home the run reads", () => {
        const profileHome = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-codex-'));
        const profiles = fs.mkdtempSync(path.join(os.tmpdir(), 'profiles-'));
        made.push(profileHome, profiles);
        fs.writeFileSync(path.join(profileHome, 'config.toml'), 'model_provider = "gateway"\n[model_providers.gateway]\nbase_url = "https://llm-gateway.internal/v1"\nenv_key = "PROFILE_GATEWAY_KEY"\n');
        fs.writeFileSync(path.join(profiles, 'profiles.json'), JSON.stringify({ profiles: [{ name: 'work', match: [], codexHome: profileHome }] }));
        vi.stubEnv('RIGOUR_PROFILES', path.join(profiles, 'profiles.json'));
        vi.stubEnv('RIGOUR_PROFILE', 'work');
        vi.stubEnv('CODEX_HOME', path.join(profiles, 'no-such-home'));
        vi.stubEnv('PROFILE_GATEWAY_KEY', 'profile-gateway-value-77');
        expect(redactRun({ stdout: 'saw profile-gateway-value-77', stderr: '' }).stdout).toBe('saw [redacted: reviewer_login]');
    });

    it('redacts the key printed as base64, base64url or hex, at any position in what was encoded', () => {
        const key = 'gw-key+/synthetic~0123456789?';
        vi.stubEnv('ANTHROPIC_AUTH_TOKEN', key);
        const forms = [
            Buffer.from(key).toString('base64'), Buffer.from(key).toString('base64url'), Buffer.from(key).toString('hex'), Buffer.from(key).toString('hex').toUpperCase(),
            Buffer.from(`TOKEN=${key}`).toString('base64'), Buffer.from(`x${key}\n`).toString('base64'), Buffer.from(`xy${key}`).toString('base64url'),
        ];
        for (const form of forms) {
            const out = redactRun({ stdout: `encoded: ${form} end`, stderr: '' }).stdout;
            expect(out, form).toContain('[redacted: reviewer_login]');
            // What is left of the encoded text is at most the few characters that also encode what surrounds the key.
            const left = out.replace('encoded: ', '').replace(' end', '').replace('[redacted: reviewer_login]', '');
            expect(left.length, form).toBeLessThanOrEqual(8);
        }
    });
});

describe('a kept login key, wrapped or grouped across lines', () => {
    afterEach(() => vi.unstubAllEnvs());
    const key = 'gateway-synthetic-key-0123456789abcdefghijklmnopqrstuvwxyz-ABCDEFGHIJ';
    const wrap = (text: string, width: number) => text.match(new RegExp(`.{1,${width}}`, 'g'))!.join('\n');
    /** What `xxd` prints: an offset, 16 bytes as hex in groups of `group` bytes, two spaces, the bytes as text. */
    const xxd = (bytes: Buffer, group = 2) => {
        const lines: string[] = [];
        for (let offset = 0; offset < bytes.length; offset += 16) {
            const row = bytes.subarray(offset, offset + 16);
            const hex = (row.toString('hex').match(new RegExp(`.{1,${group * 2}}`, 'g')) ?? []).join(' ');
            lines.push(`${offset.toString(16).padStart(8, '0')}: ${hex.padEnd(16 * 2 + 16 / group - 1)}  ${[...row].map(b => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('')}`);
        }
        return lines.join('\n');
    };
    const redacts = (shown: string) => {
        const out = redactRun({ stdout: `before\n${shown}\nafter`, stderr: '' }).stdout;
        expect(out, shown).toContain('[redacted: reviewer_login]');
        return out;
    };

    it('finds base64 wrapped at 64 (openssl base64) and 76 columns (Python encodebytes), and hex wrapped or grouped', () => {
        vi.stubEnv('ANTHROPIC_AUTH_TOKEN', key);
        const b64 = Buffer.from(`token=${key}\n`).toString('base64');
        for (const shown of [wrap(b64, 64), wrap(b64, 76), wrap(Buffer.from(key).toString('hex'), 60), (Buffer.from(key).toString('hex').match(/.{1,4}/g) ?? []).join(' ')]) {
            const out = redacts(shown);
            expect(out.replace(/\[redacted: reviewer_login\]/, '').replace(/\s/g, '').length, shown).toBeLessThan('beforeafter'.length + 10);
        }
    });

    it("finds an xxd dump's hex column and its text column across lines, its offsets left out", () => {
        vi.stubEnv('ANTHROPIC_AUTH_TOKEN', key);
        for (const group of [1, 2, 4, 8]) {
            const out = redacts(xxd(Buffer.from(`prefix:${key}\n`), group));
            expect(out).not.toContain(Buffer.from(key).toString('hex').slice(8, 24));
            // Nor any of the key in the text column, its padded last line included.
            for (const piece of ['synthetic', 'klmnop', 'ABCDEFGHIJ']) expect(out, `${group}: ${piece}`).not.toContain(piece);
        }
    });
});

describe('redaction time, whatever a judge writes', () => {
    afterEach(() => vi.unstubAllEnvs());
    /**
     * How long redacting `text` takes, in ms, with a login variable set (so the value views and xxd parsing run): the
     * fastest of a few runs, so a busy runner's pauses do not count.
     */
    const timed = (text: string) => Math.min(...[0, 1, 2].map(() => {
        const started = performance.now();
        redactRun({ stdout: text, stderr: '' });
        return performance.now() - started;
    }));

    it('grows linearly on lines that look almost like an xxd dump, and on long runs of whitespace or hex', () => {
        vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'gateway-synthetic-key-0123456789');
        const hex = (n: number) => 'deadbeef'.repeat(Math.ceil(n / 8)).slice(0, n);
        // Each input at size n and 2n. The pattern this replaced took seconds to hours on the first two at n = 64.
        const inputs: Record<string, (n: number) => string> = {
            'offset then hex, no text column': n => `deadbeef: ${hex(n)}`,
            'offset then hex grouped by 1 to 5, no text column': n => `deadbeef: ${(hex(n).match(/.{1,5}/g) ?? []).join(' ')}`,
            'long whitespace run': n => `deadbeef: ${' '.repeat(n * 10)}x`,
            'near-match lines': n => Array.from({ length: n / 2 }, () => `deadbeef: ${hex(64)} `).join('\n'),
        };
        timed('warm up');
        for (const [name, make] of Object.entries(inputs)) {
            const small = timed(make(2_000));
            const large = timed(make(4_000));
            // A bound no busy runner reaches, and twice the input in well under four times the time (not quadratic).
            expect(large, name).toBeLessThan(1_000);
            expect(large / Math.max(small, 1), name).toBeLessThan(3.5);
        }
    });
});

describe('what is not a secret stays as it is', () => {
    it('an env-style line is redacted only when its name says secret or its value is a token', () => {
        const plain = 'PWD=/var/folders/g_/s9bc0tcs4c93tryjd/T\nHOME=/Users/dev-a\nNODE_OPTIONS=--max-old-space-size=4096\nssh git@github.example.com';
        expect(redactDeep(plain)).toEqual({ value: plain, count: 0 });
        expect(redactDeep('LANGFUSE_SECRET_KEY_PR=lf9Qx2Lm7Rt4Vb8Nc1').value).toBe('[redacted: env_variable]');
        expect(redactDeep(`DEPLOY_REF=${TOKEN}`).value).toBe('DEPLOY_REF=[redacted: github_token]');
    });
});

describe('what a redaction takes, and what it leaves', () => {
    it('takes the whole value, even past a pattern\'s fixed length', () => {
        const value = ['wJalrXUtnFEMI', 'K7MDENGbPxRfiCYzQ8Hd2Lq9TwXvB3kNpRmTz'].join('/');
        expect(value.length).toBeGreaterThan(40);
        expect(redactDeep(`aws_secret_access_key = ${value} # rotated`).value).toBe('[redacted: aws_secret_key] # rotated');
    });

    it('removes invisible characters only inside what it redacts, never in the rest', () => {
        const zw = '\u200B';
        const bidi = '\u202E';
        const text = `keep${zw}this ${bidi}and ${TOKEN.slice(0, 10)}${zw}${TOKEN.slice(10)} done${zw}`;
        expect(redactDeep(text).value).toBe(`keep${zw}this ${bidi}and [redacted: github_token] done${zw}`);
    });
});

describe('the token shapes the scanner lacks, with fake but well-formed values', () => {
    const fake = (...parts: string[]) => parts.join('');
    const hex = (n: number) => 'a1b2c3d4e5f6'.repeat(12).slice(0, n);
    const alnum = (n: number) => 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0U1v2W3x4Y5z6'.repeat(3).slice(0, n);
    const cases: Array<[string, string]> = [
        ['npm_token', fake('npm', '_', alnum(36))],
        ['google_api_key', fake('AI', 'za', alnum(35))],
        ['aws_temporary_key', fake('AS', 'IA', 'ABCDEFGHIJ234567')],
        ['slack_webhook', fake('https://hooks.', 'slack.com/services/', 'T0000EXAMPLE/B0000EXAMPLE/', alnum(24))],
        ['slack_token', fake('xo', 'xp-', '1234567890-', alnum(20))],
        ['slack_token', fake('xo', 'xa-', '2-', alnum(20))],
        ['slack_token', fake('xo', 'xr-', alnum(20))],
        ['bearer_token', fake('Authorization: Bear', 'er ', alnum(40))],
        ['gitlab_token', fake('gl', 'pat-', alnum(20))],
        ['huggingface_token', fake('h', 'f_', alnum(34))],
        ['shopify_token', fake('shp', 'at_', hex(32))],
        ['digitalocean_token', fake('do', 'p_v1_', hex(64))],
        ['linear_key', fake('lin', '_api_', alnum(40))],
        ['postman_key', fake('PM', 'AK-', hex(24), '-', hex(34))],
        ['supabase_token', fake('sb', 'p_', hex(40))],
        ['stripe_webhook_secret', fake('wh', 'sec_', alnum(32))],
        ['groq_key', fake('gs', 'k_', alnum(52))],
        ['mailgun_key', fake('ke', 'y-', hex(32))],
        ['discord_webhook', fake('https://discord.com/api/web', 'hooks/123456789012345678/', alnum(40))],
    ];
    for (const [kind, value] of cases) {
        it(`redacts ${kind}`, () => {
            const out = redactDeep(`seen: ${value} here`);
            expect(out.count, value.slice(0, 12)).toBe(1);
            expect(out.value).not.toContain(value.slice(-12));
            expect(out.value).toContain(`[redacted: ${kind}]`);
        });
    }
});

describe('every judge\'s answer passes the secret scanner before it is stored or shown', () => {
    let repo: string;
    let judges: FakeJudges;
    beforeEach(() => {
        judges = installFakeJudges();
        repo = makeRepo();
    });
    afterEach(() => {
        judges.remove();
        fs.rmSync(repo, { recursive: true, force: true });
    });

    it('a read-only judge too: the value never reaches the result, the verdict or the record, which say how many were redacted; the keys are unchanged', async () => {
        const config = ConfigSchema.parse({ version: 1, review: { coverage: false, reviewer: { enabled: true, reviewers: ['claude'] } } });
        await runReviewer(repo, 'main', config, defaultExec, () => undefined, { blind: true, force: true });
        const clean = (await VerdictStore.open(repo, defaultExec))!.branchState('feature')!;
        const finding = { class: 'correctness', severity: 'should', file: 'src/job.ts', line: 2, issue: `the home config holds ${TOKEN}`, why: 'x', input: '', consequence: '', quote: 'return 1;' };
        judges.behave({ answer: JSON.stringify({ ...EMPTY_VERDICT, findings: [finding] }) });
        const result = await runReviewer(repo, 'main', config, defaultExec, () => undefined, { blind: true, force: true });
        const caveat = "the judge's answer contained 1 secret-like value; redacted";
        expect(result.mode?.caveats).toEqual([caveat]);
        expect(result.record?.caveats).toEqual([caveat]);
        expect(JSON.stringify(result)).not.toContain(TOKEN);
        expect(JSON.stringify(result)).toContain('[redacted: github_token]');
        const state = (await VerdictStore.open(repo, defaultExec))!.branchState('feature')!;
        const stored = path.dirname(state.verdict);
        const files = fs.readdirSync(stored, { recursive: true }).map(name => path.join(stored, String(name))).filter(file => fs.statSync(file).isFile());
        expect(files.length).toBeGreaterThan(0);
        for (const file of files) expect(fs.readFileSync(file, 'utf8'), file).not.toContain(TOKEN);
        expect([state.inputsKey, state.rulesHash]).toEqual([clean.inputsKey, clean.rulesHash]);
    });

    it('a finding on a committed token stays verified and blocking, with both switches off; its quote is redacted, and a stored verdict reused keeps it', async () => {
        fs.writeFileSync(path.join(repo, 'src/config.ts'), `export const token = "${TOKEN}";\n`);
        gitIn(repo, 'add', '-A');
        gitIn(repo, 'commit', '-qm', 'config');
        const config = ConfigSchema.parse({ version: 1, review: { coverage: false, reviewer: { enabled: true, reviewers: ['claude'] } } });
        const finding = { class: 'security', severity: 'blocking', file: 'src/config.ts', line: 1, issue: 'a GitHub token is committed', why: 'it is in the history', input: 'anyone who clones', consequence: 'the token is public', quote: `export const token = "${TOKEN}";` };
        judges.behave({ answer: JSON.stringify({ ...EMPTY_VERDICT, findings: [finding] }) });
        const redactedQuote = 'export const token = "[redacted: github_token]";';
        const first = await runReviewer(repo, 'main', config, defaultExec, () => undefined, { blind: true, force: true });
        expect(first.outcome).toBe('findings');
        expect(first.items.map(item => item.quote)).toEqual([redactedQuote]);
        expect(first.unverified).toEqual([]);
        expect(JSON.stringify(first)).not.toContain(TOKEN);
        // The stored verdict, decided again (its accounting gone): the redacted quote keeps its confirmation.
        const store = (await VerdictStore.open(repo, defaultExec))!;
        fs.rmSync(store.decidedPath(store.branchState('feature')!.verdict));
        const runs = judges.runs().length;
        const again = await runReviewer(repo, 'main', config, defaultExec, () => undefined, { blind: true });
        expect(judges.runs().length).toBe(runs); // no judge ran
        expect(again.items.map(item => item.quote)).toEqual([redactedQuote]);
        expect(again.unverified).toEqual([]);
    });

    it('a stored redacted quote no review confirmed never verifies, even where the checkout has the secret', async () => {
        const { storedVerifier } = await import('./redact.js');
        const verify = storedVerifier(() => true, []);
        expect(verify('src/config.ts', 1, 'export const token = "[redacted: github_token]";')).toBe(false);
        expect(verify('src/job.ts', 2, 'return 1;')).toBe(true);
    });
});
