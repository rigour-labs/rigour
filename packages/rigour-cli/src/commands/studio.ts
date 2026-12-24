import { Command } from 'commander';
import path from 'path';
import chalk from 'chalk';
import { execa } from 'execa';
import fs from 'fs-extra';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { createStudioGuard, studioLaunchUrl } from './studio-guard.js';
import { studioServer, type StudioContext } from './studio-server.js';
import { enabledHere } from './personal.js';
import { lookForHabitsInBackground } from '../agents/habits-look.js';
import { localStatePath, repositoryTop } from '@rigour-labs/core';

function announce(url: string): void {
    setTimeout(async () => {
        console.log(chalk.green(`\n✅ Rigour Studio is live at ${chalk.bold(url)}`));
        try {
            await execa('open', [url]);
        } catch {
            // non-mac or open unavailable
        }
    }, 800);
}

export const studioCommand = new Command('studio')
    .description('Open Studio: what Rigour stopped, learned and gave your agents')
    .option('-p, --port <number>', 'Port to run the studio on', '3000')
    .option('--dev', 'Opt-in: run Vite against monorepo studio source (developers only)', false)
    .action(async (options) => {
        const cwd = repositoryTop(process.cwd()) ?? process.cwd();
        const studioPort = String(options.port);
        const apiPort = parseInt(studioPort, 10) + 1;
        const eventsPath = localStatePath(cwd, 'events.jsonl');
        const __dirname = path.dirname(fileURLToPath(import.meta.url));
        const candidates = [
            path.join(__dirname, '../studio-dist'),
            path.join(__dirname, '../../studio-dist'),
            path.join(__dirname, '../../../studio-dist'),
        ];
        const localStudioDist = candidates.find((p) => fs.pathExistsSync(p)) ?? candidates[0];
        const workspaceRoot = path.join(__dirname, '../../../../');
        const guard = createStudioGuard([studioPort, apiPort]);
        const ctx: StudioContext = { cwd, eventsPath, guard, terminal: !!(process.stdin.isTTY || process.stdout.isTTY) };

        const { loadTeamConfiguration, syncTeamOutbox } = await import('@rigour-labs/core');
        // Indexing runs in its own process so the server answers while embeddings are computed.
        spawn(process.execPath, [fileURLToPath(new URL('./studio-index-worker.js', import.meta.url)), cwd], { stdio: ['ignore', 'ignore', 'inherit'] }).unref();
        lookForHabitsInBackground(cwd); // what it finds is there when the page is next read
        const syncTimer = setInterval(() => {
            void loadTeamConfiguration().then((config) => {
                if (config) return syncTeamOutbox({ cwd }).catch(() => undefined);
                return undefined;
            });
        }, 30_000);
        syncTimer.unref();

        console.log(chalk.bold.cyan('\n🛡️ Launching Rigour Studio...'));
        console.log(chalk.gray(`Project Root: ${cwd}`));

        // A personal install has no rigour.yml; only a repository Rigour does not run in at all is empty here.
        if (!(await fs.pathExists(path.join(cwd, 'rigour.yml'))) && !enabledHere(cwd)) {
            console.log(chalk.yellow('\nRigour is not set up in this repository, so Studio has little to show yet.'));
            console.log(chalk.cyan('Set it up: ') + chalk.bold('rigour setup') + chalk.dim(' (nothing goes in your repository)') + '\n');
        }

        console.log(chalk.gray(`Shadowing interactions in ${eventsPath}\n`));

        const isMonorepo = await fs.pathExists(path.join(workspaceRoot, 'packages/rigour-studio'));

        if (isMonorepo && options.dev) {
            console.log(chalk.yellow('Monorepo detected: Launching Studio in Development Mode...'));
            console.log(chalk.gray(`Vite :${studioPort} → API :${apiPort} (same-origin via proxy)`));
            try {
                const studioProcess = execa(
                    'pnpm',
                    ['--filter', '@rigour-labs/studio', 'dev', '--port', studioPort],
                    {
                        stdio: 'inherit',
                        cwd: workspaceRoot,
                        env: {
                            ...process.env,
                            RIGOUR_API_PORT: String(apiPort),
                        },
                    },
                );

                studioServer(ctx).listen(apiPort, '127.0.0.1', () => {
                    console.log(chalk.gray(`API Streamer active on 127.0.0.1:${apiPort}`));
                });
                announce(studioLaunchUrl(`http://127.0.0.1:${studioPort}`, guard));
                await studioProcess;
                return;
            } catch {
                console.log(chalk.dim('Development mode failed, falling back to standalone...'));
            }
        }

        console.log(chalk.green('Launching Studio in Standalone Mode (same-origin API)...'));
        if (!(await fs.pathExists(localStudioDist))) {
            console.error(chalk.red(`\n❌ Error: Studio UI artifacts not found at ${localStudioDist}`));
            console.log(chalk.yellow('If you are a developer, run "pnpm build" in the monorepo root first.\n'));
            process.exit(1);
        }

        // Critical UX fix: serve UI + /api on ONE port so fetch('/api/...') works.
        // Bind loopback only — Studio can accept optional vendor secrets locally.
        studioServer(ctx, localStudioDist).listen(parseInt(studioPort, 10), '127.0.0.1', () => {
            console.log(chalk.gray(`Studio + API on 127.0.0.1:${studioPort}`));
            announce(studioLaunchUrl(`http://127.0.0.1:${studioPort}`, guard));
        });
    });
