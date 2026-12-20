/**
 * Tests for init command — IDE detection, config generation, auto-hook integration.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { initCommand } from './init.js';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

describe('initCommand', () => {
    let testDir: string;

    beforeEach(() => {
        testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'init-test-'));
        // Minimal package.json for discovery
        fs.writeFileSync(path.join(testDir, 'package.json'), JSON.stringify({
            name: 'test-project',
            dependencies: { express: '^4.0.0' },
        }));
        vi.spyOn(console, 'log').mockImplementation(() => { });
        vi.spyOn(console, 'error').mockImplementation(() => { });
    });

    afterEach(() => {
        fs.rmSync(testDir, { recursive: true, force: true });
        vi.restoreAllMocks();
    });

    it('should create rigour.yml', async () => {
        await initCommand(testDir);

        const configPath = path.join(testDir, 'rigour.yml');
        expect(fs.existsSync(configPath)).toBe(true);

        const content = fs.readFileSync(configPath, 'utf-8');
        expect(content).toContain('gates:');
        expect(content).not.toMatch(/^version:|fast_gates|^planned:|input_validation|adaptive:/m); // settings nothing reads are not written
    });

    it('gives the tip about running a framework scaffolder first only in an empty folder', async () => {
        await initCommand(testDir);
        const said = (console.log as any).mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
        expect(said).not.toContain('create-next-app');
        const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'init-empty-'));
        try {
            fs.mkdirSync(path.join(empty, '.git'));
            (console.log as any).mockClear();
            await initCommand(empty);
            expect((console.log as any).mock.calls.map((c: unknown[]) => String(c[0])).join('\n')).toContain('create-next-app) BEFORE rigour setup');
        } finally {
            fs.rmSync(empty, { recursive: true, force: true });
        }
    });

    it('writes no instruction files or empty documents unless asked', async () => {
        await initCommand(testDir);
        for (const rel of ['docs/AGENT_INSTRUCTIONS.md', 'CLAUDE.md', 'AGENTS.md', '.windsurfrules', 'docs/SPEC.md', 'docs/ARCH.md']) {
            expect(fs.existsSync(path.join(testDir, rel))).toBe(false);
        }
    });

    it('should support dry-run mode', async () => {
        await initCommand(testDir, { dryRun: true });

        // Dry run should NOT create rigour.yml
        expect(fs.existsSync(path.join(testDir, 'rigour.yml'))).toBe(false);
    });

    it('should not overwrite without --force', async () => {
        // Create existing rigour.yml
        fs.writeFileSync(path.join(testDir, 'rigour.yml'), 'version: 1\nexisting: true\n');

        await initCommand(testDir);

        const content = fs.readFileSync(path.join(testDir, 'rigour.yml'), 'utf-8');
        expect(content).toContain('existing');
    });

    it('should overwrite with --force', async () => {
        // Create existing rigour.yml
        fs.writeFileSync(path.join(testDir, 'rigour.yml'), 'version: 1\nexisting: true\n');

        await initCommand(testDir, { force: true });

        // Should create backup
        expect(fs.existsSync(path.join(testDir, 'rigour.yml.bak'))).toBe(true);

        // New config should not contain 'existing'
        const content = fs.readFileSync(path.join(testDir, 'rigour.yml'), 'utf-8');
        expect(content).not.toContain('existing: true');
    });

    it('should detect Claude IDE and create hooks', async () => {
        // Create Claude marker
        fs.mkdirSync(path.join(testDir, '.claude'), { recursive: true });

        await initCommand(testDir);

        // Should have created .claude/settings.json (hooks)
        const settingsPath = path.join(testDir, '.claude', 'settings.json');
        expect(fs.existsSync(settingsPath)).toBe(true);
    });

    it('should detect Cursor IDE and create hooks', async () => {
        // Create Cursor marker
        fs.mkdirSync(path.join(testDir, '.cursor'), { recursive: true });

        await initCommand(testDir);

        // Should have created .cursor/hooks.json
        const hooksPath = path.join(testDir, '.cursor', 'hooks.json');
        expect(fs.existsSync(hooksPath)).toBe(true);
    });

    it('should update .gitignore with rigour patterns', async () => {
        await initCommand(testDir);

        const gitignorePath = path.join(testDir, '.gitignore');
        expect(fs.existsSync(gitignorePath)).toBe(true);

        const content = fs.readFileSync(gitignorePath, 'utf-8');
        expect(content).toContain('rigour-report.json');
        expect(content).toContain('.rigour/*');
        expect(content).toContain('!.rigour/dismissed.json');
        expect(content).toContain('!.rigour/backtest.json');
    });

    it('turns an older whole-directory `.rigour/` ignore into one the shared files can escape', async () => {
        fs.writeFileSync(path.join(testDir, '.gitignore'), 'node_modules\n.rigour/\n');
        await initCommand(testDir);
        const lines = fs.readFileSync(path.join(testDir, '.gitignore'), 'utf-8').split('\n');
        expect(lines).not.toContain('.rigour/');
        expect(lines.filter(l => l === '.rigour/*')).toHaveLength(1);
        expect(lines).toContain('!.rigour/dismissed.json');
    });

    it('should create .rigour/memory.json for Studio', async () => {
        await initCommand(testDir);

        const memPath = path.join(testDir, '.rigour', 'memory.json');
        expect(fs.existsSync(memPath)).toBe(true);

        const mem = JSON.parse(fs.readFileSync(memPath, 'utf-8'));
        expect(mem.memories.project_boot).toBeDefined();
    });

    it('should support --ide flag to target specific IDE', async () => {
        await initCommand(testDir, { ide: 'windsurf' });

        expect(fs.existsSync(path.join(testDir, '.windsurf', 'hooks.json'))).toBe(true);
        expect(fs.existsSync(path.join(testDir, '.claude', 'settings.json'))).toBe(false);
    });
});
