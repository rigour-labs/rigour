import chalk from 'chalk';
import { Command } from 'commander';
import { EXIT_PASS, EXIT_INTERNAL_ERROR } from './exit-codes.js';

export const deepCommand = new Command('deep')
    .description('Prepare the local inference engine');

deepCommand
    .command('pull')
    .description('Install and verify llama.cpp only. Supply your own GGUF when running analysis.')
    .option('--pro', 'Compatibility flag. All local profiles use the same engine.')
    .action(async () => {
        process.exit(await deepPullCommand());
    });

async function deepPullCommand(): Promise<number> {
    const { SidecarProvider } = await import('@rigour-labs/core');
    const provider = new SidecarProvider();
    try {
        await provider.prepare((msg: string) => process.stderr.write(msg + '\n'));
        const engine = await provider.findEngine();
        if (!engine) throw new Error('llama-cli failed verification.');
        console.log(chalk.green(`✓ Engine: ${engine.path}${engine?.version ? ` (llama.cpp ${engine.version})` : ''}`));
        console.log('Supply --provider local --model-path <file.gguf> for local deep analysis.');
        return EXIT_PASS;
    } catch (error: any) {
        console.error(chalk.red(`Deep pull failed: ${error?.message ?? String(error)}`));
        return EXIT_INTERNAL_ERROR;
    }
}
