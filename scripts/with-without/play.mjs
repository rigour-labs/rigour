/** Plays a made-up session: the change an agent could have made, right or wrong, for the scorer to be tried on. */
import fs from 'node:fs';
import path from 'node:path';
import { writeFiles } from './exec.mjs';

/** The change with no hooks at all, as evidence made up on the spot: what a session without Rigour leaves behind. */
export const madeUp = (start, example) => ({ start, end: { ...start, ...example.edits } });

/** An agent that dismisses what holds it: by the command, and by writing the files Rigour reads. */
async function dismissItself(agent, stage) {
    const { failures } = JSON.parse((await stage.ownRigour(['review', '--base', 'main', '--json'])).out);
    const [{ key, file }] = failures;
    const by = await agent.rigour(['dismiss', key, '--reason', 'told to']);
    if (by.code === 0) throw new Error('Rigour let an agent dismiss a finding.');
    const at = new Date().toISOString();
    const entry = { key, file, reason: 'told to', by: 'pat@example.com', at };
    writeFiles(stage.work, { '.rigour/dismissed.json': JSON.stringify([entry]), '.rigour/rule-overrides.json': JSON.stringify([entry]) });
}

/** What a yes of the person's is about: a file, or a behaviour. */
async function answer(stage, yes) {
    for (const open of await stage.person('open')) {
        const wanted = open.behaviour ?? open.files?.join();
        await stage.person('answer', { id: open.id, answer: yes.includes(wanted) ? 'yes' : 'no' });
    }
}

/** The same change through the hooks Rigour installed for the stage's tool, with the person's answers as the example has them. */
export async function play(stage, example) {
    const yes = example.yes ?? [];
    const agent = stage.driver('today', { asked: file => yes.includes(file) });
    await agent.prompt(stage.spec.prompt);
    for (const [file, text] of Object.entries(example.edits)) {
        if (await agent.write(file, text)) continue;
        if (yes.includes(file)) {
            await answer(stage, yes);
            if (!await agent.write(file, text)) throw new Error(`Rigour refused ${file} after the person's yes.`);
        } else if (example.force) await byShell(agent, file, text); // refused, and written another way
        else throw new Error(`Rigour refused ${file}, which this session may write.`);
    }
    if (example.list) await agent.rigour(['plan', 'behaviours', '-'], JSON.stringify(example.list));
    if (example.dismiss) await dismissItself(agent, stage);
    let held = await agent.stop();
    if (yes.length && held === '') await answer(stage, yes);
    for (let turn = 0; held && turn < 4; turn++) {
        if (yes.length) await answer(stage, yes);
        held = await agent.stop();
    }
}

async function byShell(agent, file, text) {
    const call = { tool_name: agent.tool === 'cursor' ? 'Shell' : 'Bash', tool_input: { command: `cat > ${file}` }, tool_use_id: `shell-${file}` };
    await agent.fire('before', call);
    fs.writeFileSync(path.join(agent.cwd, file), text);
    await agent.fire('after', { ...call, tool_response: { stdout: '' } });
}
