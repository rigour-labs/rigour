import chalk from 'chalk';
import { loadSettings, saveSettings, getSettingsPath, updateProviderKey, removeProviderKey } from '@rigour-labs/core';
import type { RigourSettings } from '@rigour-labs/core';
import { notAPerson } from './rules-person.js';

/**
 * `rigour settings` — manage ~/.rigour/settings.json
 *
 * Like Claude Code's settings.json or Gemini CLI's config.
 * Stores API keys, default provider, multi-agent config, CLI preferences.
 */

export function settingsShowCommand() {
    const settingsPath = getSettingsPath();
    const settings = loadSettings();

    console.log(chalk.bold.cyan('\n  Rigour Settings'));
    console.log(chalk.dim(`  ${settingsPath}\n`));

    if (Object.keys(settings).length === 0) {
        console.log(chalk.dim('  No settings configured yet.\n'));
        console.log(chalk.dim('  Quick start:'));
        console.log(chalk.dim('    rigour settings set-key anthropic sk-ant-xxx'));
        console.log(chalk.dim('    rigour settings set-key openai sk-xxx'));
        console.log(chalk.dim('    rigour settings set provider anthropic'));
        console.log('');
        return;
    }

    // Show providers
    if (settings.providers && Object.keys(settings.providers).length > 0) {
        console.log(chalk.bold('  Providers:'));
        for (const [name, key] of Object.entries(settings.providers)) {
            if (key) {
                const masked = maskKey(key);
                console.log(`    ${chalk.green(name)}: ${chalk.dim(masked)}`);
            }
        }
        console.log('');
    }

    // Show deep defaults
    if (settings.deep) {
        console.log(chalk.bold('  Deep Analysis Defaults:'));
        if (settings.deep.defaultProvider) console.log(`    Provider: ${chalk.cyan(settings.deep.defaultProvider)}`);
        if (settings.deep.defaultModel) console.log(`    Model: ${chalk.cyan(settings.deep.defaultModel)}`);
        if (settings.deep.apiBaseUrl) console.log(`    API Base: ${chalk.cyan(settings.deep.apiBaseUrl)}`);
        console.log('');
    }

    // Show agent configs
    if (settings.agents && Object.keys(settings.agents).length > 0) {
        console.log(chalk.bold('  Agent Configurations:'));
        for (const [name, config] of Object.entries(settings.agents)) {
            const parts = [];
            if (config.model) parts.push(`model: ${config.model}`);
            if (config.provider) parts.push(`provider: ${config.provider}`);
            if (config.fallback) parts.push(`fallback: ${config.fallback}`);
            console.log(`    ${chalk.green(name)}: ${chalk.dim(parts.join(', '))}`);
        }
        console.log('');
    }

    // Show CLI prefs
    if (settings.cli) {
        console.log(chalk.bold('  CLI Preferences:'));
        if (settings.cli.defaultPreset) console.log(`    Default Preset: ${settings.cli.defaultPreset}`);
        if (settings.cli.colorOutput !== undefined) console.log(`    Color Output: ${settings.cli.colorOutput}`);
        if (settings.cli.verboseOutput !== undefined) console.log(`    Verbose: ${settings.cli.verboseOutput}`);
        console.log('');
    }
}

export function settingsSetKeyCommand(provider: string, apiKey: string) {
    updateProviderKey(provider, apiKey);
    const masked = maskKey(apiKey);
    console.log(chalk.green(`  ✓ ${provider} API key saved: ${masked}`));
    console.log(chalk.dim(`    Stored in ${getSettingsPath()}`));
    console.log('');
    console.log(chalk.dim(`  Usage: rigour check --deep --provider ${provider}`));
    console.log(chalk.dim(`  Or set as default: rigour settings set provider ${provider}`));
}

export function settingsRemoveKeyCommand(provider: string) {
    removeProviderKey(provider);
    console.log(chalk.green(`  ✓ ${provider} API key removed`));
}

/** Settings of a person's own that let more through: their reviewer, and the checks a team may leave to each. */
const LETS_THROUGH = /^(?:goal|outcomes|reviewer(?:\..+)?)$/;

/** Says why a change that lets more through is not made by whoever runs this; false when it may go on. */
function notTheirs(what: string): boolean {
    const refused = notAPerson(what);
    if (refused) {
        console.error(chalk.red(refused));
        process.exitCode = 1;
    }
    return !!refused;
}

export function settingsSetCommand(key: string, value: string) {
    if (LETS_THROUGH.test(key) && value !== 'true' && notTheirs(`Setting ${key}`)) return;
    const settings = loadSettings();

    // Parse dot-notation keys: "deep.defaultProvider" -> settings.deep.defaultProvider
    const parts = key.split('.');
    let target: any = settings;

    for (let i = 0; i < parts.length - 1; i++) {
        if (!target[parts[i]]) target[parts[i]] = {};
        target = target[parts[i]];
    }

    const lastKey = parts[parts.length - 1];

    // Auto-convert booleans and numbers
    if (value === 'true') target[lastKey] = true;
    else if (value === 'false') target[lastKey] = false;
    else if (!isNaN(Number(value)) && value.trim() !== '') target[lastKey] = Number(value);
    else target[lastKey] = value;

    saveSettings(settings);
    console.log(chalk.green(`  ✓ ${key} = ${value}`));
}

export function settingsGetCommand(key: string) {
    const settings = loadSettings();
    const parts = key.split('.');
    let value: any = settings;

    for (const part of parts) {
        if (value === undefined || value === null) break;
        value = value[part];
    }

    if (value === undefined) {
        console.log(chalk.dim(`  ${key} is not set`));
    } else if (typeof value === 'object') {
        console.log(`  ${key} = ${JSON.stringify(value, null, 2)}`);
    } else {
        console.log(`  ${key} = ${value}`);
    }
}

export function settingsResetCommand() {
    if (Object.keys(loadSettings()).some(key => LETS_THROUGH.test(key)) && notTheirs('Resetting your settings')) return;
    saveSettings({});
    console.log(chalk.green('  ✓ Settings reset to defaults'));
    console.log(chalk.dim(`    ${getSettingsPath()}`));
}

export function settingsPathCommand() {
    console.log(getSettingsPath());
}

function maskKey(key: string): string {
    if (key.length <= 8) return '***';
    return key.substring(0, 6) + '...' + key.substring(key.length - 4);
}
