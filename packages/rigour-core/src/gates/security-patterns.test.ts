import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SecurityPatternsGate, checkSecurityPatterns, findCredentials, isCredentialFinding } from './security-patterns.js';
import { FIX_BY_TYPE, FIX_UNKNOWN, VULNERABILITY_PATTERNS } from './security-patterns-data.js';
import { mustFix } from '../review/quiet.js';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execFileSync } from 'child_process';

describe('SecurityPatternsGate', () => {
    let testDir: string;

    beforeEach(() => {
        testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'security-test-'));
    });

    afterEach(() => {
        fs.rmSync(testDir, { recursive: true, force: true });
    });

    describe('gate initialization', () => {
        it('should create gate with default config', () => {
            const gate = new SecurityPatternsGate();
            expect(gate.id).toBe('security-patterns');
            expect(gate.title).toBe('Security Pattern Detection');
        });

        it('should skip when not enabled', async () => {
            const gate = new SecurityPatternsGate({ enabled: false });
            const failures = await gate.run({ cwd: testDir });
            expect(failures).toEqual([]);
        });
    });

    describe('what blocks', () => {
        // Built at run time: no credential-shaped literal is kept in the repository.
        const AWS = 'AKIA' + 'Q7XJ4P2M8K3L5N9R';
        const STRIPE = 'sk_' + 'live_' + '9fQ2xWm4Lp8Zr7Tn3Kb6Vd1Y';
        const KEY = '-----BEGIN ' + 'RSA PRIVATE KEY-----';
        const findings = async (files: Record<string, string>, config = {}) => {
            fs.mkdirSync(path.join(testDir, 'src'), { recursive: true });
            for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(testDir, 'src', name), body);
            return new SecurityPatternsGate(config).run({ cwd: testDir });
        };

        it('blocks on a credential in a format only a real secret has', async () => {
            const found = await findings({
                'aws.ts': `export const id = '${AWS}';\n`,
                'pay.ts': `export const key = '${STRIPE}';\n`,
                'key.ts': `export const pem = \`${KEY}\nMIIE\`;\n`,
            });
            for (const file of ['src/aws.ts', 'src/pay.ts', 'src/key.ts']) {
                const f = found.find(x => x.files?.[0] === file);
                expect(f, file).toMatchObject({ certainty: 'proven' });
                expect(mustFix(f!), file).toBe(true);
            }
        });

        it('names a real credential as one, and only that: what still blocks a push in report-only', async () => {
            const found = await findings({
                'aws.ts': `export const id = '${AWS}';\n`,
                'db.ts': `export const password = 'Xk9mP2qLw7Rt';\nexport const html = (el: any, v: string) => { el.innerHTML = v; };\n`,
            });
            expect(found.filter(isCredentialFinding).map(f => f.files?.[0])).toEqual(['src/aws.ts']);
            expect(found.filter(f => !isCredentialFinding(f)).length).toBeGreaterThan(0); // a plain assignment and the XSS are not
        });

        it('never fires on a provider\'s documented example or placeholder key', async () => {
            const examples = {
                'aws-example.ts': `// e.g. ${'AKIA' + 'IOSFODNN7' + 'EXAMPLE'}\nexport const id = '${'AKIA' + 'QWERTYUIO' + 'EXAMPLE'}';\n`,
                'stripe-x.ts': `export const key = '${'sk_' + 'live_' + 'x'.repeat(24)}';\n`,
                'stripe-0.ts': `export const key = '${'rk_' + 'live_' + '0'.repeat(24)}';\n`,
                'stripe-your.ts': `export const key = '${'sk_' + 'live_' + 'yourSecretKeyGoesHere1234'}';\n`,
            };
            // Each would match the key pattern itself: only the exclusion keeps it out.
            const keyPattern = /\b(?:AKIA[0-9A-Z]{16}|(?:sk|rk)_live_[0-9a-zA-Z]{24,})\b/;
            for (const body of Object.values(examples)) expect(keyPattern.test(body), body).toBe(true);
            const found = await findings(examples);
            expect(found.filter(f => /AWS|Stripe|Cloud/.test(f.details))).toEqual([]);
        });

        it('still blocks a real key whose random text happens to contain "your" or "EXAMPLE"', async () => {
            const found = await findings({
                'gh.ts': `export const t = '${'ghp_' + 'Ab3YoUrQ9xLm2Pz7Kd4Wn8Rt'}';\n`,
                'pem.ts': `export const pem = \`${'-----BEGIN ' + 'PRIVATE KEY-----'}\nMIIEvYoUrQIBADANBgkq\`;\n`,
            });
            for (const file of ['src/gh.ts', 'src/pem.ts']) {
                const f = found.find(x => x.files?.[0] === file);
                expect(f, file).toMatchObject({ certainty: 'proven' });
                expect(mustFix(f!), file).toBe(true);
            }
        });

        it('shows string-built SQL and innerHTML as notes, never a block, unless the team opts in', async () => {
            const files = {
                'db.ts': 'export function find(db: any, id: string) {\n  return db.query(`SELECT * FROM users WHERE id = ${id}`);\n}\n',
                'view.ts': 'export function show(el: any, html: string) {\n  el.innerHTML = html;\n}\n',
            };
            const found = await findings(files);
            for (const file of ['src/db.ts', 'src/view.ts']) {
                const f = found.find(x => x.files?.[0] === file);
                expect(f, file).toMatchObject({ certainty: 'likely' });
                expect(mustFix(f!), file).toBe(false);
            }
            const opted = await findings(files, { block: true });
            expect(opted.filter(f => f.files?.[0] === 'src/db.ts').every(mustFix)).toBe(true);
        });
    });

    describe('a call written in a string or a comment', () => {
        const scan = async (name: string, body: string) => {
            const filePath = path.join(testDir, name);
            fs.writeFileSync(filePath, body);
            return (await checkSecurityPatterns(filePath)).map(v => [v.type, v.line]);
        };

        it('is no call: a message, a JS string and a trailing comment give no finding', async () => {
            expect(await scan('fixtures.py', 'MSG = "subprocess.call(cmd, shell=True)"\nOTHER = "eval(user_input)"\nx = 1  # subprocess.call(c, shell=True)\n')).toEqual([]);
            expect(await scan('msg.ts', 'const msg = "eval(req.body)";\nconst note = `res.send(req.query.q)`; // eval(input)\n')).toEqual([]);
        });

        it('still flags the real calls, on the line after a regex literal holding a quote', async () => {
            expect(await scan('run.py', 'import subprocess\nsubprocess.call(cmd, shell=True)\n')).toEqual([['command_injection', 2]]);
            expect(await scan('handler.ts', 'const q = /"/;\neval(req.body);\n')).toEqual([['unsafe_output', 2]]);
        });

        it('still flags what is about strings: a secret in a literal, one written inside a string, a bare token', async () => {
            const found = await scan('config.py', 'api_key = "sk-abcdefghijklmnopqrstuvwxyz123456"\nENV = "api_key=\'Xk9pQ2vL8mZr4Tw7\'"\nTOKEN = "ghp_abcdefghijklmnopqrstuvwxyz0123456789"\n');
            // A provider-format key is a hard-coded secret; a secret-named key given a literal is a plain assignment.
            expect(found.filter(([type]) => type === 'hardcoded_secrets').map(([, line]) => line).sort()).toEqual([1, 3]);
            expect(found.filter(([type]) => type === 'secret_assignment').map(([, line]) => line).sort()).toEqual([1, 2]);
        });
    });

    describe('a secret under a quoted key', () => {
        it('is found in JSON, a Python dict and a JS object; a key that only starts with the word is not one', async () => {
            const scan = async (name: string, body: string) => {
                const filePath = path.join(testDir, name);
                fs.writeFileSync(filePath, body);
                return (await checkSecurityPatterns(filePath)).filter(v => v.type === 'secret_assignment').map(v => v.line);
            };
            expect(await scan('creds.ts', 'export const creds = {"password": "Xk9pQ2vL8mZr4Tw7"};\n')).toEqual([1]);
            expect(await scan('settings.py', "SETTINGS = {'api_key': 'Xk9pQ2vL8mZr4Tw7'}\n")).toEqual([1]);
            expect(await scan('client.js', 'const auth = { "access_token": "Xk9pQ2vL8mZr4Tw7" };\n')).toEqual([1]);
            expect(await scan('form.ts', 'const labels = { password_hint: "Xk9pQ2vL8mZr4Tw7" };\n')).toEqual([]);
        });
    });

    describe('SQL injection detection', () => {
        it('should detect string concatenation in queries', async () => {
            const filePath = path.join(testDir, 'db.ts');
            fs.writeFileSync(filePath, `
                const userId = req.params.id;
                db.query("SELECT * FROM users WHERE id = " + userId + " LIMIT 1");
            `);

            const vulns = await checkSecurityPatterns(filePath);
            expect(vulns.some(v => v.type === 'sql_injection')).toBe(true);
        });

        it('should detect template literal SQL', async () => {
            const filePath = path.join(testDir, 'query.ts');
            fs.writeFileSync(filePath, `
                db.execute(\`SELECT * FROM users WHERE id = \${userId}\`);
            `);

            const vulns = await checkSecurityPatterns(filePath);
            expect(vulns.some(v => v.type === 'sql_injection')).toBe(true);
        });

        it('should NOT flag non-SQL template interpolation in normal function calls', async () => {
            const filePath = path.join(testDir, 'status.ts');
            fs.writeFileSync(filePath, `
                logger.info(\`Current version: \${current} -> \${latest}\`);
            `);

            const vulns = await checkSecurityPatterns(filePath);
            expect(vulns.some(v => v.type === 'sql_injection')).toBe(false);
        });
    });

    describe('XSS detection', () => {
        it('should detect innerHTML assignment', async () => {
            const filePath = path.join(testDir, 'dom.js');
            fs.writeFileSync(filePath, `
                element.innerHTML = userInput;
            `);

            const vulns = await checkSecurityPatterns(filePath);
            expect(vulns.some(v => v.type === 'xss')).toBe(true);
        });

        it('should detect dangerouslySetInnerHTML', async () => {
            const filePath = path.join(testDir, 'component.tsx');
            fs.writeFileSync(filePath, `
                <div dangerouslySetInnerHTML={{ __html: content }} />
            `);

            const vulns = await checkSecurityPatterns(filePath);
            expect(vulns.some(v => v.type === 'xss')).toBe(true);
        });
    });

    describe('hardcoded secrets detection', () => {
        it('should detect hardcoded API keys', async () => {
            const filePath = path.join(testDir, 'config.ts');
            fs.writeFileSync(filePath, `
                const API_KEY = "sk-1234567890abcdefghijklmnopqrst";
            `);

            const vulns = await checkSecurityPatterns(filePath);
            expect(vulns.some(v => v.type === 'hardcoded_secrets')).toBe(true);
        });

        it('should detect private keys', async () => {
            const filePath = path.join(testDir, 'key.ts');
            fs.writeFileSync(filePath, `
                const privateKey = "-----BEGIN RSA PRIVATE KEY-----";
            `);

            const vulns = await checkSecurityPatterns(filePath);
            expect(vulns.some(v => v.type === 'hardcoded_secrets')).toBe(true);
        });

        it('does not take a UI label that mentions a password for a secret', async () => {
            const filePath = path.join(testDir, 'be.ts');
            fs.writeFileSync(filePath, `
                export default { authForm: { hidePassword: 'Схаваць пароль', showPassword: 'Show the password' } };
            `);

            const vulns = await checkSecurityPatterns(filePath);
            expect(vulns.some(v => v.type === 'hardcoded_secrets')).toBe(false);
        });

        it('should detect password assignments', async () => {
            const filePath = path.join(testDir, 'auth.ts');
            fs.writeFileSync(filePath, `
                const password = "supersecretpassword123";
            `);

            const vulns = await checkSecurityPatterns(filePath);
            expect(vulns.some(v => v.type === 'secret_assignment')).toBe(true);
        });
    });

    describe('insecure randomness detection', () => {
        it('should detect Math.random usage', async () => {
            const filePath = path.join(testDir, 'token.ts');
            fs.writeFileSync(filePath, `
                const token = Math.random().toString(36);
            `);

            const vulns = await checkSecurityPatterns(filePath);
            expect(vulns.some(v => v.type === 'insecure_randomness')).toBe(true);
        });
    });

    describe('command injection detection', () => {
        it('detects imported shell execution with user input', async () => {
            const filePath = path.join(testDir, 'shell.ts');
            fs.writeFileSync(filePath, `
                import { exec as runShell } from 'node:child_process';
                runShell(\`ls \${req.query.path}\`);
            `);

            const vulns = await checkSecurityPatterns(filePath);
            expect(vulns.some(v => v.type === 'command_injection')).toBe(true);
        });

        it('does not treat RegExp.exec or unrelated methods as shell execution', async () => {
            const filePath = path.join(testDir, 'template.ts');
            fs.writeFileSync(filePath, `
                const separator = HB_ELSE.exec(body);
                const other = LIQUID_BRANCH.exec(user);
                const local = { exec(value: string) { return value; } };
                local.exec(request.body);
            `);

            const vulns = await checkSecurityPatterns(filePath);
            expect(vulns.filter(v => v.type === 'command_injection')).toEqual([]);
        });

        it('detects namespace, require, and shell-enabled spawn calls', async () => {
            const filePath = path.join(testDir, 'shell.js');
            fs.writeFileSync(filePath, `
                const cp = require('child_process');
                const { exec: runShell } = require('node:child_process');
                cp.exec(req.body.command);
                runShell(user.command);
                cp.spawn(process.env.SHELL, [input], { shell: true });
                cp.spawn(process.env.SHELL, [input]);
            `);

            const vulns = await checkSecurityPatterns(filePath);
            expect(vulns.filter(v => v.type === 'command_injection')).toHaveLength(3);
        });

        it('does not use an imported shell binding shadowed by a parameter', async () => {
            const filePath = path.join(testDir, 'shadow.ts');
            fs.writeFileSync(filePath, `
                import { exec } from 'child_process';
                function parse(exec: RegExp) { return exec.exec(body); }
                function run(exec: (value: string) => void) { exec(user); }
            `);

            const vulns = await checkSecurityPatterns(filePath);
            expect(vulns.filter(v => v.type === 'command_injection')).toEqual([]);
        });
    });

    describe('severity filtering', () => {
        it('should block on high severity by default', async () => {
            const gate = new SecurityPatternsGate({ enabled: true });

            const filePath = path.join(testDir, 'test.ts');
            fs.writeFileSync(filePath, `
                element.innerHTML = userInput;
            `);

            const failures = await gate.run({ cwd: testDir });
            expect(failures.length).toBeGreaterThan(0);
        });

        it('should respect block_on_severity threshold', async () => {
            const gate = new SecurityPatternsGate({
                enabled: true,
                block_on_severity: 'critical'
            });

            // innerHTML is 'high', not 'critical'
            const filePath = path.join(testDir, 'test.ts');
            fs.writeFileSync(filePath, `
                element.innerHTML = userInput;
            `);

            const failures = await gate.run({ cwd: testDir });
            expect(failures).toHaveLength(0); // High severity not blocked
        });

        it('should skip fixture-style test files for gate-level scans', async () => {
            const gate = new SecurityPatternsGate({ enabled: true });
            const fixturePath = path.join(testDir, 'auth.test.ts');
            fs.writeFileSync(fixturePath, `
                const password = "supersecretpassword123";
                eval(req.body.code);
            `);

            const failures = await gate.run({ cwd: testDir });
            expect(failures).toHaveLength(0);
        });
    });
});

describe('what a security finding tells the agent to do', () => {
    it("gives every pattern type its own fix, never another type's", () => {
        const types = [...new Set(VULNERABILITY_PATTERNS.map(p => p.type))];
        for (const type of types) expect(FIX_BY_TYPE[type], type).toBeDefined();
        expect(new Set(types.map(type => FIX_BY_TYPE[type])).size).toBe(types.length); // no two types share advice
        expect(FIX_BY_TYPE.hardcoded_secrets).not.toMatch(/parameter/i);
        expect(FIX_BY_TYPE.sql_injection).toMatch(/query parameters/);
        expect(FIX_UNKNOWN).not.toMatch(/parameter|escape|environment/i);
    });

    it('tells a hard-coded key to move to the environment, and to rotate it only once its line is in a commit', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'security-hint-'));
        const hint = async () => (await new SecurityPatternsGate({}).run({ cwd: dir, ignore: [] } as any))[0].hint ?? '';
        const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
        try {
            const key = ['AKIA', 'Z9Y8X7W6V5U4T3Q2'].join('');
            fs.mkdirSync(path.join(dir, 'src'));
            fs.writeFileSync(path.join(dir, 'src', 'config.ts'), `export const awsKey = "${key}";\n`);
            // Outside git: nothing is known about its history.
            const [finding] = await new SecurityPatternsGate({}).run({ cwd: dir, ignore: [] } as any);
            expect(finding.hint).toMatch(/environment variable or a secrets manager\. If the key was ever committed, pushed or shared, rotate it\.$/);
            expect(finding.hint).not.toMatch(/parameter/i);
            expect(JSON.stringify(finding)).not.toContain(key);
            // Written, not committed: take it out before the commit; never "it is in the history now".
            git('init', '-q');
            git('config', 'user.email', 't@example.com');
            git('config', 'user.name', 'T');
            expect(await hint()).toMatch(/This line is not committed yet: take the key out before you commit\./);
            expect(await hint()).not.toMatch(/repository history/);
            // Committed: it is in the history, so rotate it.
            git('add', '.');
            git('commit', '-q', '-m', 'config');
            expect(await hint()).toMatch(/Rotate the key: this line is in a commit, so the key is in the repository history\.$/);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('findCredentials (a commit\'s added lines, as the push gate reads them)', () => {
    // Built at run time: no credential-shaped literal is kept in the repository.
    const key = 'AKIA' + 'Z9X8C7V6B5N4M3L2';

    it('finds a credential in a real secret\'s format, at the file\'s own line number', () => {
        const found = findCredentials(`const a = 1;\nconst k = '${key}';`, 'src/k.ts', [10, 11]);
        expect(found).toEqual([expect.objectContaining({ line: 11, match: key })]);
        expect(findCredentials(`AWS=${key}\n`, '.env.local')).toHaveLength(1);
    });

    it('passes over what the review passes over: tests, fixtures, docs, lockfiles, documented example keys', () => {
        expect(findCredentials(`const k = '${key}';`, 'src/k.test.ts')).toEqual([]);
        expect(findCredentials(`const k = '${key}';`, 'test/fixtures/k.ts')).toEqual([]);
        expect(findCredentials(`const k = '${key}';`, 'README.md')).toEqual([]);
        expect(findCredentials(`"k": "${key}"`, 'package-lock.json')).toEqual([]);
        expect(findCredentials(`AWS=${key}`, '.env.example')).toEqual([]);
        expect(findCredentials(`const k = '${'AKIA' + 'IOSFODNN7EXAMPLE'}';`, 'src/k.ts')).toEqual([]);
    });
});
