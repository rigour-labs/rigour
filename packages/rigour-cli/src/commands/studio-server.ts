/** What Studio's page asks for: its API, held to its own host, key and a person at a terminal, and the page itself. */
import path from 'path';
import fs from 'fs-extra';
import { spawnSync } from 'child_process';
import http from 'http';
import type { IncomingMessage, ServerResponse } from 'http';
import { randomUUID } from 'crypto';
import { fileURLToPath } from 'url';
import { followStudioEvents } from './studio-events.js';
import { resolveStudioVersion } from './studio-contracts.js';
import { loadStudioLearnedRules } from './studio-learned-rules.js';
import { studioMemory } from './studio-memory.js';
import { loadPrePrReview } from './studio-pre-pr.js';
import { refuseStudioRequest, STUDIO_KEY_HEADER, type StudioGuard } from './studio-guard.js';
import { localStatePath, rigourUserDir } from '@rigour-labs/core';

export type StudioContext = {
    cwd: string;
    eventsPath: string;
    guard: StudioGuard;
    /** Whether Studio was started at a terminal, where a person reads the link that opens it. */
    terminal: boolean;
};

/** The one write that decides nothing: it reads the findings again. Every other is a person's to make. */
const DECIDES_NOTHING = '/api/recheck';

function sendJson(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
}

async function handleApiRequest(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    ctx: StudioContext,
): Promise<boolean> {
    if (!url.pathname.startsWith('/api')) return false;

    const refusal = refuseStudioRequest(req, ctx.guard);
    if (refusal) {
        sendJson(res, 403, { error: refusal });
        return true;
    }
    const requestOrigin = req.headers.origin;
    if (typeof requestOrigin === 'string' && ctx.guard.allowedOrigins.has(requestOrigin)) {
        res.setHeader('Access-Control-Allow-Origin', requestOrigin);
        res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS, POST, DELETE');
    res.setHeader('Access-Control-Allow-Headers', `Content-Type, ${STUDIO_KEY_HEADER}`);
    res.setHeader('X-Rigour-Api-Version', '1');

    if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return true;
    }

    const { cwd, eventsPath } = ctx;

    if (req.method !== 'GET' && req.method !== 'HEAD' && url.pathname !== DECIDES_NOTHING) {
        const refused = (await import('./studio-rules.js')).whyNotAPersons(ctx.terminal);
        if (refused) {
            sendJson(res, 403, { error: refused });
            return true;
        }
    }

    const { serveReadRoute } = await import('./studio-read-routes.js');
    if (await serveReadRoute(req.method, url, cwd, res, sendJson)) return true;

    if (url.pathname === '/api/events') {
        res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
        });
        res.write(': connected\n\n');

        const readEvents = followStudioEvents(eventsPath);
        let reading = false;
        let ticks = 0;
        const poll = async () => {
            if (reading) return;
            reading = true;
            try {
                for (const line of await readEvents()) {
                    if (res.destroyed) break;
                    res.write(`data: ${line}\n\n`);
                }
            } catch {
                // The log may not exist yet. Retry on the next poll.
            } finally {
                reading = false;
            }
        };
        const poller = setInterval(() => {
            if (++ticks % 15 === 0) res.write(': heartbeat\n\n');
            void poll();
        }, 1_000);
        res.on('close', () => clearInterval(poller));
        void poll();
        return true;
    }

    if (url.pathname === '/api/info') {
        try {
            const __dirname = path.dirname(fileURLToPath(import.meta.url));
            const cliPkgPath = path.join(__dirname, '../../package.json');
            const mcpPkgCandidates = [
                path.join(__dirname, '../../../rigour-mcp/package.json'),
                path.join(__dirname, '../../../../packages/rigour-mcp/package.json'),
            ];
            const cliPkg = (await fs.pathExists(cliPkgPath)) ? await fs.readJson(cliPkgPath) : {};
            let mcpVersion = '';
            for (const candidate of mcpPkgCandidates) {
                if (await fs.pathExists(candidate)) {
                    const mcpPkg = await fs.readJson(candidate);
                    mcpVersion = mcpPkg.version || mcpVersion;
                    break;
                }
            }
            const studioVersion = resolveStudioVersion(cliPkg.version, mcpVersion);
            const { repoName } = await import('./studio-info.js');
            // The repository's name only: never its path (the person's username in every screenshot), never a package's.
            sendJson(res, 200, {
                projectName: repoName(cwd),
                branch: currentBranch(cwd),
                teamSync: Boolean(await (await import('@rigour-labs/core')).loadTeamConfiguration()),
                studioVersion,
                mcpVersion,
                brainDb: path.join(rigourUserDir(), 'rigour.db'),
            });
        } catch (e: any) {
            res.writeHead(500);
            res.end(e.message);
        }
        return true;
    }

    if (url.pathname === '/api/learned-rules') {
        try {
            const rules = loadStudioLearnedRules(cwd);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(rules));
        } catch (e: any) {
            res.writeHead(500);
            res.end(e.message);
        }
        return true;
    }

    if (url.pathname === '/api/memory') {
        try {
            sendJson(res, 200, studioMemory(cwd));
        } catch (e: any) {
            sendJson(res, 500, { error: e.message });
        }
        return true;
    }

    if (url.pathname === '/api/health') {
        try {
            const { getSystemHealth } = await import('@rigour-labs/core');
            sendJson(res, 200, await getSystemHealth(cwd));
        } catch (e: any) {
            sendJson(res, 503, { schemaVersion: 1, generatedAt: new Date().toISOString(), error: e.message });
        }
        return true;
    }

    if (url.pathname === '/api/lessons' && req.method === 'POST') {
        let body = '';
        req.on('data', (chunk) => (body += chunk));
        req.on('end', async () => {
            try {
                const { decideLessonFromStudio } = await import('./studio-lessons.js');
                const decided = await decideLessonFromStudio(cwd, JSON.parse(body || '{}'));
                sendJson(res, decided.status, decided.body);
            } catch (e: any) {
                sendJson(res, 400, { error: e.message });
            }
        });
        return true;
    }

    if (url.pathname === '/api/index-stats') {
        try {
            const indexPath = localStatePath(cwd, 'patterns.json');
            if (await fs.pathExists(indexPath)) {
                const { readIndex } = await import('@rigour-labs/core/pattern-index');
                const index = readIndex(indexPath);
                if (!index) throw new Error(`${indexPath} cannot be read; rigour index builds it again`);
                // An index of an earlier version holds its vectors, 384 numbers per pattern, and the view never draws them.
                sendJson(res, 200, { ...index, patterns: (index.patterns ?? []).map(withoutEmbedding) });
            } else {
                sendJson(res, 200, { patterns: [], stats: { totalPatterns: 0, totalFiles: 0, byType: {} } });
            }
        } catch (e: any) {
            sendJson(res, 500, { error: e.message });
        }
        return true;
    }

    if (url.pathname === '/api/week') {
        try {
            const { loadWeek } = await import('./studio-week.js');
            // What an older version of the checks opened is checked again before it is listed (a no-op once done).
            const { recheckEditFindings } = await import('./hooks-check-repos.js');
            await recheckEditFindings(cwd).catch(() => undefined);
            sendJson(res, 200, loadWeek(cwd));
        } catch (e: any) {
            sendJson(res, 500, { error: e.message });
        }
        return true;
    }

    if (url.pathname === '/api/recheck' && req.method === 'POST') {
        try {
            const { recheckEditFindings } = await import('./hooks-check-repos.js');
            sendJson(res, 200, await recheckEditFindings(cwd, true));
        } catch (e: any) {
            sendJson(res, 500, { error: e.message });
        }
        return true;
    }

    if (url.pathname === '/api/dismiss' && req.method === 'POST') {
        let body = '';
        req.on('data', (chunk) => (body += chunk));
        req.on('end', async () => {
            try {
                const payload = JSON.parse(body || '{}');
                const reason = typeof payload.reason === 'string' ? payload.reason.trim() : '';
                if (typeof payload.key !== 'string' || !reason) {
                    sendJson(res, 400, { error: 'A finding key and a reason are required.' });
                    return;
                }
                const { dismissFinding, reportedBreak } = await import('@rigour-labs/core');
                // A broken rule is accepted, not dismissed: its own record, and never from a Studio an agent started.
                if (reportedBreak(cwd, payload.key)) {
                    const { overrideFromStudio } = await import('./studio-rules.js');
                    sendJson(res, 200, overrideFromStudio(cwd, payload.key, reason));
                    return;
                }
                const ok = dismissFinding(cwd, payload.key, reason, 'studio');
                sendJson(res, ok ? 200 : 400, ok ? { success: true } : { error: 'Not a finding key.' });
            } catch (e: any) {
                sendJson(res, 400, { error: e.message });
            }
        });
        return true;
    }

    if (url.pathname === '/api/reviewer' && req.method === 'GET') {
        try {
            const { loadStudioReviewer } = await import('./studio-reviewer.js');
            sendJson(res, 200, await loadStudioReviewer(cwd));
        } catch (e: any) {
            sendJson(res, 500, { error: e.message });
        }
        return true;
    }

    if (['/api/reviewer/settings', '/api/reviewer/team', '/api/reviewer/dismiss'].includes(url.pathname) && req.method === 'POST') {
        try {
            const body = JSON.parse((await readBody(req)) || '{}');
            const { saveStudioReviewer, saveTeamReviewer, dismissFromStudio } = await import('./studio-reviewer.js');
            const write = { '/api/reviewer/settings': saveStudioReviewer, '/api/reviewer/team': saveTeamReviewer, '/api/reviewer/dismiss': dismissFromStudio }[url.pathname]!;
            sendJson(res, 200, await write(cwd, body));
        } catch (e: any) {
            sendJson(res, 400, { error: e.message });
        }
        return true;
    }

    if (url.pathname === '/api/rules' && (req.method === 'GET' || req.method === 'POST')) {
        try {
            const { loadStudioRules, saveStudioRule } = await import('./studio-rules.js');
            sendJson(res, 200, req.method === 'GET' ? loadStudioRules(cwd) : saveStudioRule(cwd, JSON.parse((await readBody(req)) || '{}')));
        } catch (e: any) {
            sendJson(res, req.method === 'GET' ? 500 : 400, { error: e.message });
        }
        return true;
    }

    const switchPath = /^\/api\/switches\/([a-z]+)$/.exec(url.pathname);
    if (switchPath && (req.method === 'GET' || req.method === 'POST')) {
        try {
            const { loadStudioSwitch, saveStudioSwitch, switchNamed } = await import('./studio-switches.js');
            const name = switchNamed(switchPath[1]);
            if (!name) sendJson(res, 404, { error: `no switch named ${switchPath[1]}` });
            else sendJson(res, 200, req.method === 'GET' ? await loadStudioSwitch(cwd, name) : await saveStudioSwitch(cwd, name, JSON.parse((await readBody(req)) || '{}')));
        } catch (e: any) {
            sendJson(res, req.method === 'GET' ? 500 : 400, { error: e.message });
        }
        return true;
    }

    if (url.pathname === '/api/answer' && req.method === 'POST') {
        try {
            const { answerFromStudio } = await import('./studio-needs.js');
            sendJson(res, 200, answerFromStudio(cwd, JSON.parse((await readBody(req)) || '{}')));
        } catch (e: any) {
            sendJson(res, 400, { error: e.message });
        }
        return true;
    }

    if (url.pathname === '/api/review-lessons' && req.method === 'POST') {
        try {
            const { decideReviewLesson } = await import('./studio-learning.js');
            sendJson(res, 200, decideReviewLesson(cwd, JSON.parse((await readBody(req)) || '{}')));
        } catch (e: any) {
            sendJson(res, 400, { error: e.message });
        }
        return true;
    }

    if (url.pathname === '/api/compiled-checks' && req.method === 'POST') {
        try {
            const { decideCompiledCheckFromStudio, proposeChecksFromStudio } = await import('./studio-learning.js');
            const body = JSON.parse((await readBody(req)) || '{}');
            sendJson(res, 200, body?.propose === true ? proposeChecksFromStudio(cwd) : decideCompiledCheckFromStudio(cwd, body));
        } catch (e: any) {
            sendJson(res, 400, { error: e.message });
        }
        return true;
    }

    if (url.pathname === '/api/learning') {
        try {
            const { loadLearning } = await import('./studio-learning.js');
            sendJson(res, 200, await loadLearning(cwd));
        } catch (e: any) {
            sendJson(res, 500, { error: e.message });
        }
        return true;
    }

    if (url.pathname === '/api/progress') {
        try {
            const { loadProgress } = await import('./studio-progress.js');
            sendJson(res, 200, await loadProgress(cwd));
        } catch (e: any) {
            sendJson(res, 500, { error: e.message });
        }
        return true;
    }

    if (url.pathname === '/api/activity') {
        try {
            const { loadActivity } = await import('./studio-activity.js');
            sendJson(res, 200, { sessions: loadActivity(cwd) });
        } catch (e: any) {
            sendJson(res, 500, { error: e.message });
        }
        return true;
    }

    if (url.pathname === '/api/context') {
        try {
            const { loadAgentContext } = await import('./studio-context.js');
            sendJson(res, 200, await loadAgentContext(cwd));
        } catch (e: any) {
            sendJson(res, 500, { error: e.message });
        }
        return true;
    }

    if (url.pathname === '/api/setup') {
        try {
            const { checkRepoSetup } = await import('./repo-setup.js');
            const { loadConfig, configSource } = await import('./review-config.js');
            const config = await loadConfig(cwd, {}).catch(() => undefined);
            sendJson(res, 200, { checks: await checkRepoSetup(cwd), testPolicy: config && { enabled: config.gates.verification_integrity.enabled, source: configSource(cwd, {}) } });
        } catch (e: any) {
            sendJson(res, 500, { error: e.message });
        }
        return true;
    }

    if (url.pathname === '/api/pre-pr-review') {
        try {
            sendJson(res, 200, loadPrePrReview(cwd));
        } catch (e: any) {
            sendJson(res, 500, { error: e.message });
        }
        return true;
    }

    if (url.pathname === '/api/arbitrate' && req.method === 'POST') {
        let body = '';
        req.on('data', (chunk) => (body += chunk));
        req.on('end', async () => {
            try {
                const decision = JSON.parse(body);
                if (decision.decision !== 'approve' && decision.decision !== 'reject') {
                    sendJson(res, 400, { error: 'decision must be approve or reject' });
                    return;
                }
                const { signArbitrationDecision } = await import('@rigour-labs/core');
                const proof = await signArbitrationDecision(
                    cwd, String(decision.requestId ?? ''), decision.decision,
                    typeof decision.command === 'string' ? decision.command : undefined,
                );
                if (!proof) {
                    sendJson(res, 403, { error: 'Unknown, changed, expired or already decided approval request' });
                    return;
                }
                const logEntry =
                    JSON.stringify({
                        id: randomUUID(),
                        timestamp: new Date().toISOString(),
                        tool: 'human_arbitration',
                        requestId: decision.requestId,
                        decision: decision.decision,
                        proof,
                        status: decision.decision === 'approve' ? 'success' : 'error',
                        arbitrated: true,
                    }) + '\n';
                await fs.appendFile(eventsPath, logEntry);
                sendJson(res, 200, { success: true });
            } catch (e: any) {
                res.writeHead(500);
                res.end(e.message);
            }
        });
        return true;
    }

    res.writeHead(404);
    res.end();
    return true;
}

const MAX_BODY = 64 * 1024;

/** A request body, whole, and never more than a settings change needs. */
function readBody(req: IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
        let body = '';
        req.on('data', chunk => {
            body += chunk;
            if (body.length > MAX_BODY) {
                req.destroy();
                reject(new Error('request body too large'));
            }
        });
        req.on('end', () => resolve(body));
        req.on('error', reject);
    });
}

/** Studio's page and API, or its API alone where Vite serves the page. A request it cannot read is refused, and never ends the process. */
export function studioServer(ctx: StudioContext, studioDist?: string): http.Server {
    return http.createServer(async (req, res) => {
        let url: URL;
        try {
            url = new URL(req.url || '/', 'http://127.0.0.1');
        } catch {
            sendJson(res, 400, { error: 'not a path' });
            return;
        }
        try {
            if (await handleApiRequest(req, res, url, ctx)) return;
            if (studioDist) return await serveStaticFile(studioDist, url.pathname, res);
            res.writeHead(404);
            res.end();
        } catch (e: any) {
            if (!res.headersSent) res.writeHead(500);
            res.end(e.message || 'Internal error');
        }
    });
}

async function serveStaticFile(studioDist: string, pathname: string, res: ServerResponse): Promise<void> {
    let filePath = path.join(studioDist, pathname === '/' ? 'index.html' : pathname);
    if (!(await fs.pathExists(filePath)) || (await fs.stat(filePath)).isDirectory()) {
        filePath = path.join(studioDist, 'index.html');
    }
    const content = await fs.readFile(filePath);
    const ext = path.extname(filePath);
    const contentTypes: Record<string, string> = {
        '.html': 'text/html',
        '.js': 'application/javascript',
        '.css': 'text/css',
        '.json': 'application/json',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.svg': 'image/svg+xml',
        '.ico': 'image/x-icon',
    };
    // The page is revalidated so an upgraded Rigour serves its new Studio; hashed assets never change.
    const cacheControl = ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable';
    res.writeHead(200, { 'Content-Type': contentTypes[ext] || 'application/octet-stream', 'Cache-Control': cacheControl });
    res.end(content);
}

/** A pattern as Studio shows it: everything but its embedding vector. */
function withoutEmbedding<T extends { embedding?: unknown }>(pattern: T): Omit<T, 'embedding'> {
    const { embedding: _embedding, ...rest } = pattern;
    return rest;
}

/** The checked-out branch, or null outside git or on a detached HEAD. */
function currentBranch(cwd: string): string | null {
    const result = spawnSync('git', ['-C', cwd, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' });
    const branch = result.status === 0 ? result.stdout.trim() : '';
    return branch && branch !== 'HEAD' ? branch : null;
}
