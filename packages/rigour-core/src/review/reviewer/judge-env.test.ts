import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { insideAgentSession, judgeUnset, loginVariableRefusal, ownLoginValues, secretVariables } from './judge-env.js';
import { codexModel, judgeRefusal, readOnlyConfig } from './codex-model.js';
import { runCodeUnset } from './run-code.js';
import { ADAPTERS } from './adapters.js';
import { defaultExec } from './exec.js';

/** The variables a Claude Desktop session sets for the commands it runs (names as measured; values synthetic). */
const HOST = {
    CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'claude-desktop', CLAUDE_CODE_CHILD_SESSION: '1', CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH: '1',
    CLAUDE_CODE_SESSION_ID: 'synthetic-session', CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/synthetic.sock', ANTHROPIC_BASE_URL: 'https://proxy.example.invalid',
};

describe("a judge's environment", () => {
    it('drops CLAUDE_CODE_ENTRYPOINT for every judge, with Rigour\'s own key and what the team names, and nothing else', () => {
        expect(judgeUnset('claude', {})).toEqual(['RIGOUR_API_KEY', 'CLAUDE_CODE_ENTRYPOINT']);
        expect(judgeUnset('codex', { codex: { unset: ['OPENAI_API_KEY'] } })).toEqual(['RIGOUR_API_KEY', 'CLAUDE_CODE_ENTRYPOINT', 'OPENAI_API_KEY']);
        for (const kept of [...Object.keys(HOST).filter(name => name !== 'CLAUDE_CODE_ENTRYPOINT'), ...Object.keys(ADAPTERS.claude.env ?? {})]) expect(judgeUnset('claude', {})).not.toContain(kept);
    });

    it('reaches the judge without CLAUDE_CODE_ENTRYPOINT, with the rest of the session and the isolation Rigour sets', async () => {
        const saved = { ...process.env };
        Object.assign(process.env, HOST);
        try {
            const print = ['-e', 'process.stdout.write(JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(CLAUDE|ANTHROPIC)/.test(k)))))'];
            const run = await defaultExec(process.execPath, print, { cwd: os.tmpdir(), timeoutMs: 30_000, env: ADAPTERS.claude.env, unset: judgeUnset('claude', {}) });
            const seen = JSON.parse(run.stdout);
            expect(seen).not.toHaveProperty('CLAUDE_CODE_ENTRYPOINT');
            expect(seen).toMatchObject({ ...Object.fromEntries(Object.entries(HOST).filter(([name]) => name !== 'CLAUDE_CODE_ENTRYPOINT')), CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' });
        } finally {
            for (const name of Object.keys(HOST)) if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name];
        }
    });

    it("knows when Rigour runs inside another agent's session", () => {
        expect(insideAgentSession({ CLAUDECODE: '1' })).toBe(true);
        expect(insideAgentSession({ CLAUDE_CODE_ENTRYPOINT: 'cli' })).toBe(true);
        expect(insideAgentSession({ ANTHROPIC_BASE_URL: 'https://proxy.example.invalid' })).toBe(false);
    });
});

describe('the variables a judge that runs code runs without', () => {
    const removed = [
        'EXAMPLE_API_KEY', 'SIGNING_KEYS', 'DEPLOY_TOKEN', 'APP_SECRET', 'APP_SECRETS', 'DB_PASSWORD', 'SMTP_PASSWD', 'FTP_PASS', 'MYSQL_PWD', 'CLOUD_CREDENTIAL', 'CLOUD_CREDENTIALS', 'ACME_PAT',
        'AZURE_STORAGE_CONNECTION_STRING', 'MONGO_URI', 'SENTRY_DSN', 'SLACK_WEBHOOK', 'SLACK_WEBHOOK_URL', 'NPM_CONFIG__AUTH', 'npm_config__authToken', 'KUBECONFIG', 'DOCKER_HOST',
        'GOOGLE_APPLICATION_CREDENTIALS', 'DATABASE_URL', 'GITHUB_TOKEN', 'NPM_TOKEN', 'NODE_AUTH_TOKEN', 'AWS_REGION', 'AWS_PROFILE', 'GH_HOST', 'SSH_AUTH_SOCK', 'ANTHROPIC_API_KEY',
        // The words anywhere in the name, any case: not only at its end.
        'LANGFUSE_SECRET_KEY_PR', 'EXAMPLE_TOKEN_FILE', 'DB_PASSWORD_PRIMARY', 'SMTP_PASSWD_2', 'API_KEY_ID', 'CREDENTIAL_PROCESS', 'acme_secret_value', 'PubKeyPath',
    ];
    // Lookalikes the toolchain reads, kept: Hugging Face's tokenizers switch and zsh's key timeout name a setting, not a
    // secret. And codex's own login key (here the judge is codex).
    const kept = ['PATH', 'HOME', 'PWD', 'OLDPWD', 'TMPDIR', 'LANG', 'SHELL', 'DOCS_URL', 'CODEX_HOME', 'NODE_ENV', 'BYPASS', 'TERM_PROGRAM_VERSION', 'TOKENIZERS_PARALLELISM', 'KEYTIMEOUT', 'OPENAI_API_KEY'];

    it('removes every secret-looking name, a URL holding a password, and keeps the rest', () => {
        const env = Object.fromEntries([...removed, ...kept].map(name => [name, 'x']));
        env.CACHE_URL = 'redis://user:pw@cache.example.com';
        expect(secretVariables('codex', env)).toEqual([...removed, 'CACHE_URL'].sort());
    });

    it("keeps the judge's own login variables, never another judge's", () => {
        const env = { CLAUDE_CODE_OAUTH_TOKEN: 'x', ANTHROPIC_API_KEY: 'x', ANTHROPIC_AUTH_TOKEN: 'x', OPENAI_API_KEY: 'x', CODEX_API_KEY: 'x', CODEX_HOME: '/h', AWS_SECRET_ACCESS_KEY: 'x' };
        expect(secretVariables('claude', env)).toEqual(['AWS_SECRET_ACCESS_KEY', 'CODEX_API_KEY', 'OPENAI_API_KEY']);
        expect(secretVariables('codex', env)).toEqual(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']);
    });

    it("keeps a codex provider's env_key, but never Rigour's own key, even when named as one", () => {
        const env = { GATEWAY_KEY: 'x', RIGOUR_API_KEY: 'x' };
        expect(secretVariables('codex', env, ['GATEWAY_KEY'])).toEqual(['RIGOUR_API_KEY']);
        expect(secretVariables('codex', env, ['RIGOUR_API_KEY'])).toEqual(['GATEWAY_KEY', 'RIGOUR_API_KEY']);
    });
});

describe('a codex provider env_key that is not a model login', () => {
    it('is not kept, and says why: a cloud or GitHub credential, Rigour\'s own key, or the other judge\'s login', () => {
        for (const name of ['AWS_SECRET_ACCESS_KEY', 'GH_TOKEN', 'GITHUB_TOKEN', 'NPM_TOKEN', 'DATABASE_URL', 'RIGOUR_API_KEY', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']) {
            expect(loginVariableRefusal('codex', name), name).toBeTruthy();
            expect(secretVariables('codex', { [name]: 'x' }, [name]), name).toEqual([name]);
        }
        expect(loginVariableRefusal('codex', 'GATEWAY_KEY')).toBeUndefined();
        expect(loginVariableRefusal('claude', 'OPENAI_API_KEY')).toBe("OPENAI_API_KEY is codex's login");
    });

    it('makes a codex judge that would run code stay read-only, with the reason', () => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-'));
        try {
            fs.writeFileSync(path.join(home, 'config.toml'), 'model_provider = "gateway"\n[model_providers.gateway]\nbase_url = "https://llm-gateway.internal/v1"\nenv_key = "AWS_SECRET_ACCESS_KEY"\n');
            expect(codexModel(home).refused).toBe("codex's provider env_key is not kept for a judge that runs code: AWS_SECRET_ACCESS_KEY is a cloud, GitHub or system credential, not a model login");
            // A read-only judge keeps its environment: it still gets the provider, as overrides.
            expect(readOnlyConfig('codex', { CODEX_HOME: home })).toEqual({ codexConfig: ['-c', 'model_provider="gateway"', '-c', 'model_providers.gateway.base_url="https://llm-gateway.internal/v1"', '-c', 'model_providers.gateway.env_key="AWS_SECRET_ACCESS_KEY"'] });
            expect(judgeRefusal('codex', 'codex-cli 0.173.0', false, { CODEX_HOME: home })).toBeUndefined();
        } finally {
            fs.rmSync(home, { recursive: true, force: true });
        }
    });

    it("passes an Azure provider's api-version, env_http_headers, requires_openai_auth and the login settings through, and refuses only literal secrets", () => {
        // Judged by key names, these ordinary setups were refused for every review (query_params, env_http_headers, auth).
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-'));
        try {
            fs.writeFileSync(path.join(home, 'config.toml'), [
                'model = "gpt-5.4"', 'model_provider = "azure"', 'cli_auth_credentials_store = "keyring"', 'forced_login_method = "api"', '',
                '[model_providers.azure]', 'base_url = "https://example-resource.openai.azure.example/openai"', 'env_key = "AZURE_OPENAI_API_KEY"',
                'query_params = { "api-version" = "2025-04-01-preview" }', 'requires_openai_auth = false', 'env_http_headers = { "X-Team-Token" = "TEAM_TOKEN_VAR" }', '',
            ].join('\n'));
            const overrides = readOnlyConfig('codex', { CODEX_HOME: home }).codexConfig ?? [];
            expect(overrides).toEqual(expect.arrayContaining([
                'model_providers.azure.query_params={ "api-version" = "2025-04-01-preview" }', 'model_providers.azure.requires_openai_auth=false',
                'model_providers.azure.env_http_headers={ "X-Team-Token" = "TEAM_TOKEN_VAR" }', 'cli_auth_credentials_store="keyring"', 'forced_login_method="api"',
            ]));
            expect(judgeRefusal('codex', 'codex-cli 0.173.0', true, { CODEX_HOME: home })).toBeUndefined();
            for (const secret of ['query_params = { "api-key" = "abc123" }', 'http_headers = { "Authorization" = "Bearer abc" }', 'http_headers = { "x-team" = "sk-live-0123456789abcdef" }', 'experimental_bearer_token = "abc"']) {
                fs.writeFileSync(path.join(home, 'config.toml'), ['model_provider = "azure"', '[model_providers.azure]', 'base_url = "https://example-resource.openai.azure.example/openai"', secret, ''].join('\n'));
                expect(judgeRefusal('codex', 'codex-cli 0.173.0', false, { CODEX_HOME: home }), secret).toContain('codex judge refused');
            }
        } finally {
            fs.rmSync(home, { recursive: true, force: true });
        }
    });

    it('refuses any literal http_headers and any query parameter but api-version, whatever its shape', () => {
        // Judged by name or value pattern, these headers were passed back on the command line.
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-'));
        const provider = ['model_provider = "azure"', '[model_providers.azure]', 'base_url = "https://example-resource.openai.azure.example/openai"'];
        try {
            const leaks = [
                ['http_headers = { "X-Team" = "q7Zt" }'],
                ['http_headers = { "X-Team" = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl" }'],
                ['http_headers = { "X-Team" = "aGVsbG8+d29ybGQ/Zm9v=" }'],
                ['http_headers = { X-Team = "q7Zt" }'],
                ["http_headers = { 'X-Team' = 'q7Zt' }"],
                ['[model_providers.azure.http_headers]', '"X-Team" = "q7Zt"'],
                ['[model_providers.azure.http_headers]', 'X-Team = "q7Zt"'],
                ['query_params = { "deployment" = "q7Zt" }'],
                ['query_params = { "api-version" = "2025-04-01", "code" = "q7Zt" }'],
                ['query_params = { "api-version" = "sk-live-0123456789abcdef" }'],
                ['[model_providers.azure.query_params]', '"code" = "q7Zt"'],
            ];
            for (const leak of leaks) {
                fs.writeFileSync(path.join(home, 'config.toml'), [...provider, ...leak, ''].join('\n'));
                expect(judgeRefusal('codex', 'codex-cli 0.173.0', false, { CODEX_HOME: home }), leak.join(' ')).toContain('codex judge refused');
                expect(JSON.stringify(readOnlyConfig('codex', { CODEX_HOME: home })), leak.join(' ')).not.toContain('q7Zt');
            }
            fs.writeFileSync(path.join(home, 'config.toml'), [...provider, '[model_providers.azure.query_params]', '"api-version" = "2025-04-01-preview"', ''].join('\n'));
            expect(judgeRefusal('codex', 'codex-cli 0.173.0', true, { CODEX_HOME: home })).toBeUndefined();
            // A key in the base_url's path is a credential too.
            fs.writeFileSync(path.join(home, 'config.toml'), ['model_provider = "azure"', '[model_providers.azure]', 'base_url = "https://llm.example.test/v1/sk-live-0123456789abcdef/openai"', ''].join('\n'));
            expect(judgeRefusal('codex', 'codex-cli 0.173.0', false, { CODEX_HOME: home })).toContain('codex judge refused');
            // The dotted form of api-version is passed back, as the inline table codex reads from -c; the table form too.
            for (const form of [['query_params."api-version" = "2025-04-01-preview"'], ['[model_providers.azure.query_params]', '"api-version" = "2025-04-01-preview"']]) {
                fs.writeFileSync(path.join(home, 'config.toml'), [...provider, ...form, ''].join('\n'));
                expect(judgeRefusal('codex', 'codex-cli 0.173.0', true, { CODEX_HOME: home }), form.join(' ')).toBeUndefined();
                expect(readOnlyConfig('codex', { CODEX_HOME: home }).codexConfig, form.join(' ')).toContain('model_providers.azure.query_params={ "api-version" = "2025-04-01-preview" }');
            }
        } finally {
            fs.rmSync(home, { recursive: true, force: true });
        }
    });

    it('refuses a read-only codex judge whose provider carries credentials: it can run neither with its config.toml nor without', () => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-'));
        try {
            fs.writeFileSync(path.join(home, 'config.toml'), 'model_provider = "acme"\n[model_providers.acme]\nbase_url = "https://llm.example.com/v1"\nhttp_headers = { "x-example-auth" = "1" }\n');
            expect(judgeRefusal('codex', 'codex-cli 0.173.0', false, { CODEX_HOME: home })).toBe("codex judge refused: codex's provider config carries credentials Rigour won't put on a command line, and with its config.toml a trusted repository's .codex/config.toml would run its commands on this machine");
            expect(readOnlyConfig('codex', { CODEX_HOME: home })).toEqual({});
            fs.writeFileSync(path.join(home, 'config.toml'), 'model = "gpt-5.4"\n');
            expect(judgeRefusal('codex', 'codex-cli 0.173.0', true, { CODEX_HOME: home })).toBeUndefined();
            expect(readOnlyConfig('codex', { CODEX_HOME: home })).toEqual({ codexConfig: ['-c', 'model="gpt-5.4"'] });
            expect(readOnlyConfig('claude', { CODEX_HOME: home })).toEqual({});
        } finally {
            fs.rmSync(home, { recursive: true, force: true });
        }
    });
});

describe('what run_code unsets', () => {
    it("keeps the judge's unset list whole: Rigour's own key never reaches codex, even named as its provider's env_key", () => {
        const env = { RIGOUR_API_KEY: 'x', OPENAI_API_KEY: 'x', AWS_PROFILE: 'p', ANTHROPIC_AUTH_TOKEN: 'x' };
        const unset = runCodeUnset('codex', judgeUnset('codex', {}), ['RIGOUR_API_KEY'], env);
        expect(unset).toEqual(expect.arrayContaining(['RIGOUR_API_KEY', 'AWS_PROFILE', 'ANTHROPIC_AUTH_TOKEN']));
        expect(unset).not.toContain('OPENAI_API_KEY');
        // What the team unsets for a judge stays unset, its own login included.
        expect(runCodeUnset('codex', judgeUnset('codex', { codex: { unset: ['OPENAI_API_KEY'] } }), [], env)).toContain('OPENAI_API_KEY');
    });
});

describe('the login values redacted wherever they appear', () => {
    it("lists every judge's kept login value and the extra key, longest first, never a place or a value too short to be a key", () => {
        const env = { ANTHROPIC_AUTH_TOKEN: 'gateway-token-1234', OPENAI_API_KEY: 'openai-key-12', GATEWAY_KEY: 'provider-key-123456789', CODEX_HOME: '/Users/someone/.codex', CODEX_API_KEY: 'short', RIGOUR_API_KEY: 'rigour-key-12345' };
        const values = ownLoginValues(env, ['GATEWAY_KEY']);
        for (const kept of ['provider-key-123456789', 'gateway-token-1234', 'openai-key-12']) {
            expect(values).toContain(kept);
            expect(values).toContain(Buffer.from(kept).toString('hex'));
        }
        for (const never of ['/Users/someone/.codex', 'short', 'rigour-key-12345', Buffer.from('rigour-key-12345').toString('hex')]) expect(values).not.toContain(never);
        expect(values).toEqual([...values].sort((a, b) => b.length - a.length));
        expect(ownLoginValues({})).toEqual([]);
    });
});
