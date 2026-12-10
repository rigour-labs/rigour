/**
 * What a judge's CLI must not see. A judge runs with the person's environment, because that is how
 * an agent CLI finds its login or its API key; but a key meant for something else must not reach
 * it. RIGOUR_API_KEY (Rigour's own model-review key) never does, and a team names any other
 * variable per judge in review.reviewer.judge_env (e.g. OPENAI_API_KEY holding a gateway key).
 */
const NEVER_TO_JUDGES = ['RIGOUR_API_KEY'];

/**
 * What a host agent session sets for the commands it runs that makes a judge part of that session rather than a run
 * of its own. Measured with Claude Code 2.1.285 started from a Claude Desktop session: CLAUDE_CODE_ENTRYPOINT
 * (claude-desktop) alone gives the judge the desktop app's tools (Artifact, SendUserFile, plugin and skill
 * suggestions), its agent and skills, and authenticates it through the desktop host instead of the judge's own login or
 * key, so an expired login answers nothing instead of failing. Nothing else is stripped: the rest of a session's
 * variables changed neither, and ANTHROPIC_BASE_URL can be a person's own proxy.
 */
const HOST_SESSION = ['CLAUDE_CODE_ENTRYPOINT'];

/** Variables that say this process runs inside another agent's session (any vendor's CLI may be started from one). */
const AGENT_SESSION_MARKERS = ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT'];

export function judgeUnset(name: string, judgeEnv: Record<string, { unset: string[] }>): string[] {
    return [...new Set([...NEVER_TO_JUDGES, ...HOST_SESSION, ...(judgeEnv[name]?.unset ?? [])])];
}

/** Whether Rigour runs inside another agent's session: said with a judge that gives no answer, as a likely cause. */
export function insideAgentSession(env: NodeJS.ProcessEnv = process.env): boolean {
    return AGENT_SESSION_MARKERS.some(name => !!env[name]?.trim());
}

/**
 * A variable whose name says it holds a secret, or a way to one: the words anywhere in the name, any case
 * (`LANGFUSE_SECRET_KEY_PR`), and the endings that name one (a connection string, a webhook, a DSN).
 */
const SECRET_NAME = /SECRET|TOKEN|PASSWORD|PASSWD|KEY|CREDENTIAL|(_PASS|_PWD|_PAT|_URI|_DSN|WEBHOOK(_URL)?)$|CONNECTION_STRING|^NPM_CONFIG__AUTH/i;
/** Names those words appear in that name a setting the toolchain reads, not a secret. */
const NOT_SECRET = new Set(['TOKENIZERS_PARALLELISM', 'KEYTIMEOUT']);
const SECRET_PREFIX = /^(AWS_|GH_)/i;
/** Exact names: a database URL, the tokens package managers and GitHub read, and what reaches a cluster, a daemon or an agent's keys. */
const SECRET_NAMES = new Set(['DATABASE_URL', 'GITHUB_TOKEN', 'NPM_TOKEN', 'NODE_AUTH_TOKEN', 'KUBECONFIG', 'DOCKER_HOST', 'GOOGLE_APPLICATION_CREDENTIALS', 'SSH_AUTH_SOCK']);
/** A URL with a user (and usually a password) in it: `postgres://user:pass@host`. */
const URL_WITH_CREDENTIALS = /^[a-z][a-z0-9+.-]*:\/\/[^/\s@]+@/i;
/**
 * What each judge's own login needs, kept: removing it would sign the judge out, and a judge behind a company's model
 * gateway logs in with a key (ANTHROPIC_AUTH_TOKEN, OPENAI_API_KEY). Safe because the run-code sandbox has no network
 * (judge-sandbox.ts); a kept value the judge prints is redacted by value (ownLoginValues, redact.ts).
 */
const OWN_LOGIN: Record<string, string[]> = {
    claude: ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'],
    codex: ['CODEX_HOME', 'OPENAI_API_KEY', 'CODEX_API_KEY'],
};
/** Kept login variables that name a place, not a secret: never redacted by value. */
const LOGIN_PLACES = new Set(['CODEX_HOME']);
/** A value shorter than this is too common to redact wherever it appears. */
const MIN_REDACTED_VALUE = 8;

/**
 * The variables a judge that runs code must not see: whatever a scratch script could read and print. Its own login
 * stays (OWN_LOGIN, and `extra`: a codex provider's `env_key`); the other judge's, and Rigour's own key, never do.
 */
export function secretVariables(judge: string, env: NodeJS.ProcessEnv = process.env, extra: string[] = []): string[] {
    const own = extra.filter(name => !loginVariableRefusal(judge, name));
    const keep = new Set(['CODEX_HOME', ...(OWN_LOGIN[judge] ?? []), ...own]);
    return Object.keys(env).filter(name => !keep.has(name) && (secretName(name) || (/_URL$/i.test(name) && URL_WITH_CREDENTIALS.test(env[name] ?? '')))).sort();
}

/**
 * Why `name`, given as a judge's own login (a codex provider's `env_key`), is not kept for a judge that runs code:
 * Rigour's own key, a cloud or GitHub credential (AWS_*, GH_*, GITHUB_TOKEN, ...), or another judge's login. Undefined
 * when it may be kept.
 */
export function loginVariableRefusal(judge: string, name: string): string | undefined {
    const upper = name.toUpperCase();
    if (NEVER_TO_JUDGES.includes(upper)) return `${name} is Rigour's own key, never passed to a judge`;
    if (SECRET_PREFIX.test(name) || SECRET_NAMES.has(upper)) return `${name} is a cloud, GitHub or system credential, not a model login`;
    const other = Object.entries(OWN_LOGIN).find(([owner, names]) => owner !== judge && names.includes(upper));
    return other ? `${name} is ${other[0]}'s login` : undefined;
}

/**
 * The values of every judge's kept login (and of `extra`, a codex provider's `env_key`) set in `env`, longest first:
 * a judge that prints one bare, with no name or known shape around it, still has it redacted.
 */
export function ownLoginValues(env: NodeJS.ProcessEnv = process.env, extra: string[] = []): string[] {
    const names = new Set([...Object.values(OWN_LOGIN).flat(), ...extra].filter(name => !LOGIN_PLACES.has(name)));
    const values = [...names].map(name => env[name]?.trim() ?? '').filter(value => value.length >= MIN_REDACTED_VALUE);
    return [...new Set(values.flatMap(encodedForms))].filter(form => form.length >= MIN_REDACTED_VALUE).sort((a, b) => b.length - a.length);
}

/**
 * A value as a judge could print it to get it past a plain match: as it is, in hex (either case), and in base64 and
 * base64url. Base64 depends on where the value starts within what was encoded, so each of the three alignments is
 * kept, without the characters that also encode what came before or after it.
 */
export function encodedForms(value: string): string[] {
    const bytes = Buffer.from(value, 'utf8');
    const hex = bytes.toString('hex');
    const base64 = [0, 1, 2].flatMap(shift => {
        const encoded = Buffer.concat([Buffer.alloc(shift), bytes]).toString('base64').replace(/=+$/, '');
        const start = shift ? 4 : 0;
        const end = (shift + bytes.length) % 3 ? encoded.length - (encoded.length % 4 || 4) : encoded.length;
        const core = encoded.slice(start, end);
        return [core, core.replace(/\+/g, '-').replace(/\//g, '_')];
    });
    return [value, hex, hex.toUpperCase(), ...base64];
}

/** Whether a variable's name says it holds a secret (also what the redaction of an env-style line asks, redact.ts). */
export function secretName(name: string): boolean {
    return !NOT_SECRET.has(name.toUpperCase()) && (SECRET_NAME.test(name) || SECRET_PREFIX.test(name) || SECRET_NAMES.has(name.toUpperCase()));
}

/**
 * Git, told to ask no one for a credential: no helper (the keychain, a credential store), no terminal prompt, no
 * askpass program, no global config. Set for a judge that runs code; the sandbox closes the keychain itself (docs/REVIEWER.md).
 */
export const GIT_WITHOUT_CREDENTIALS: Record<string, string> = {
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'credential.helper', GIT_CONFIG_VALUE_0: '', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '',
    // Nor the person's own git config (a helper, a token in a header, an alias): the sandbox denies reading it anyway.
    GIT_CONFIG_GLOBAL: '/dev/null',
};
