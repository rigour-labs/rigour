/**
 * Stand-ins for the judges' models, for checks that run the real `claude` and `codex` with no login and nothing spent.
 * `next(results, tools)` says what the model does: `{ name, input }` calls a tool (`namespace` too, where codex gave one),
 * a string is its answer. `results` is what the tools said so far, `tools` the names it was offered.
 */
const events = (res, list) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const event of list) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
};
let made = 0;

/** Anthropic's messages API, as far as Claude Code needs it. */
export function claudeModel(body, res, next) {
    const results = (body.messages ?? []).flatMap(m => (Array.isArray(m.content) ? m.content : [])).filter(b => b.type === 'tool_result').map(b => (typeof b.content === 'string' ? b.content : (b.content ?? []).map(c => c.text ?? '').join('')));
    const move = next(results, (body.tools ?? []).map(tool => tool.name));
    const call = typeof move === 'string' ? undefined : { type: 'tool_use', id: `toolu_${++made}`, name: move.name };
    const [stop, usage] = [call ? 'tool_use' : 'end_turn', { input_tokens: 1, output_tokens: 1 }];
    const message = { id: `msg_${++made}`, type: 'message', role: 'assistant', model: body.model, stop_sequence: null, usage };
    if (!body.stream) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ...message, content: [call ? { ...call, input: move.input } : { type: 'text', text: move }], stop_reason: stop }));
        return;
    }
    events(res, [
        { type: 'message_start', message: { ...message, content: [], stop_reason: null } },
        { type: 'content_block_start', index: 0, content_block: call ? { ...call, input: {} } : { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: call ? { type: 'input_json_delta', partial_json: JSON.stringify(move.input) } : { type: 'text_delta', text: move } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } },
        { type: 'message_stop' },
    ]);
}

/** OpenAI's responses API, as far as Codex needs it. A tool of a namespace is offered as `<namespace>.<name>`. */
export function codexModel(body, res, next) {
    const results = (body.input ?? []).filter(item => /_output$/.test(item.type ?? '')).map(item => (typeof item.output === 'string' ? item.output : JSON.stringify(item.output)));
    const move = next(results, (body.tools ?? []).flatMap(tool => (tool.type === 'namespace' ? tool.tools.map(t => `${tool.name}.${t.name}`) : [tool.name ?? tool.type])));
    const item = typeof move === 'string'
        ? { type: 'message', id: `msg_${++made}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: move, annotations: [] }] }
        : { type: 'function_call', id: `fc_${++made}`, call_id: `call_${made}`, name: move.name, ...(move.namespace ? { namespace: move.namespace } : {}), arguments: JSON.stringify(move.input), status: 'completed' };
    const response = { id: `resp_${++made}`, object: 'response', status: 'completed', model: body.model, output: [item], usage: { input_tokens: 1, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 2 } };
    events(res, [
        { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
        { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress' } },
        { type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response },
    ]);
}
