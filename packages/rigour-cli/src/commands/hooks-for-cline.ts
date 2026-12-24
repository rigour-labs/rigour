/** Cline's hooks: two scripts of its own under `.clinerules/hooks/`. */
import type { CheckerCommandSpec, GeneratedFile } from './hooks-types.js';

export function generateClineHooks(checker: CheckerCommandSpec, block: boolean, dlp: boolean = true): GeneratedFile[] {
    const files: GeneratedFile[] = [{
        path: '.clinerules/hooks/PostToolUse',
        content: buildClineScript(checker, block),
        executable: true,
        description: 'Cline PostToolUse executable hook — quality checks after file writes',
    }];

    if (dlp) {
        files.push({
            path: '.clinerules/hooks/PreToolUse',
            content: buildClineDLPScript(checker),
            executable: true,
            description: 'Cline PreToolUse DLP hook — credential warnings before agent execution',
        });
    }

    return files;
}

function buildClineScript(checker: CheckerCommandSpec, block: boolean): string {
    const blockArgLiteral = block ? `, '--block'` : '';
    return `#!/usr/bin/env node
/**
 * Cline PostToolUse hook for Rigour.
 * Receives JSON on stdin with { toolName, toolInput }.
 */
const WRITE_TOOLS = ['write_to_file', 'replace_in_file'];

let data = '';
process.stdin.on('data', chunk => { data += chunk; });
process.stdin.on('end', async () => {
    try {
        const payload = JSON.parse(data);
        if (!WRITE_TOOLS.includes(payload.toolName)) {
            process.stdout.write(JSON.stringify({}));
            return;
        }
        const filePath = payload.toolInput?.path || payload.toolInput?.file_path;
        if (!filePath) {
            process.stdout.write(JSON.stringify({}));
            return;
        }

        const { spawnSync } = require('child_process');
        const command = ${JSON.stringify(checker.command)};
        const baseArgs = ${JSON.stringify(checker.args)};
        const proc = spawnSync(
            command,
            [...baseArgs, '--files', filePath${blockArgLiteral}],
            { encoding: 'utf-8', timeout: 5000 }
        );
        if (proc.error) {
            throw proc.error;
        }
        const raw = (proc.stdout || '').trim();
        if (!raw) {
            throw new Error(proc.stderr || 'Rigour hook checker returned no output');
        }
        const result = JSON.parse(raw);
        if (result.status === 'fail') {
            const msgs = result.failures
                .map(f => \`[rigour/\${f.gate}] \${f.file}: \${f.message}\`)
                .join('\\n');
            process.stdout.write(JSON.stringify({
                contextModification: \`\\n[Rigour] \${result.failures.length} issue(s):\\n\${msgs}\\nPlease fix before continuing.\`,
            }));
        } else {
            process.stdout.write(JSON.stringify({}));
        }
    } catch (err) {
        process.stderr.write(\`Rigour hook error: \${err.message}\\n\`);
        process.stdout.write(JSON.stringify({}));
    }
});
`;
}

function buildClineDLPScript(checker: CheckerCommandSpec): string {
    return `#!/usr/bin/env node
/**
 * Cline PreToolUse DLP hook for Rigour.
 * Warns about possible credentials before agent execution.
 */
let data = '';
process.stdin.on('data', chunk => { data += chunk; });
process.stdin.on('end', async () => {
    try {
        const payload = JSON.parse(data);
        const textsToScan = [];
        if (payload.toolInput) {
            for (const [key, value] of Object.entries(payload.toolInput)) {
                if (typeof value === 'string' && value.length > 5) {
                    textsToScan.push(value);
                }
            }
        }
        if (textsToScan.length === 0) {
            process.stdout.write(JSON.stringify({}));
            return;
        }

        const { spawnSync } = require('child_process');
        const command = ${JSON.stringify(checker.command)};
        const baseArgs = ${JSON.stringify(checker.args)};
        const proc = spawnSync(
            command,
            [...baseArgs, '--mode', 'dlp', '--stdin'],
            // Note: joining with \\n is safe — credential patterns match within single values.
            // A credential split across two toolInput fields would be malformed regardless.
            { input: textsToScan.join('\\n'), encoding: 'utf-8', timeout: 3000 }
        );
        if (proc.error) throw proc.error;
        const raw = (proc.stdout || '').trim();
        if (!raw) {
            process.stdout.write(JSON.stringify({}));
            return;
        }
        const result = JSON.parse(raw);
        if (result.status !== 'clean') {
            const msgs = result.detections
                .map(d => \`[rigour/dlp/\${d.type}] \${d.description} → \${d.recommendation}\`)
                .join('\\n');
            const label = result.status === 'blocked' ? 'BLOCKED' : 'warning';
            process.stdout.write(JSON.stringify({
                contextModification: \`\\n⚠️ [Rigour DLP] \${result.detections.length} possible credential(s) \${label}:\\n\${msgs}\`,
            }));
            if (result.status === 'blocked') process.exit(2);
        } else {
            process.stdout.write(JSON.stringify({}));
        }
    } catch (err) {
        process.stderr.write(\`Rigour DLP hook error: \${err.message}\\n\`);
        process.stdout.write(JSON.stringify({}));
    }
});
`;
}
