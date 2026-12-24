/** The rules the team wrote for itself, on the Governance page: what breaking each does, how it gets checked, and the breaks people accepted. TeamRulesParts.tsx draws it. */
import React, { useState } from 'react';
import { hasStudioKey, studioWrite } from '../studioWrite';
import { useStudioJson } from './storyData';
import { TeamRulesCard, type RuleMode, type TeamRulesData } from './TeamRulesParts';

export const TeamRules: React.FC = () => {
    const { data, error, reload } = useStudioJson<TeamRulesData>('/api/rules');
    const [saving, setSaving] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const [diff, setDiff] = useState<string | null>(null);
    if (error) return <div className="st-empty">Couldn't load your team's rules: {error}.</div>;
    if (!data) return <div className="st-sub">Loading…</div>;
    const save = async (id: string, mode: RuleMode | null) => {
        // A first rigour.yml makes this the team's setup: asked once, here, before it is written.
        if (!data.teamFile && !window.confirm('This repository has no rigour.yml. Saving creates one, and from then on it uses the team setup. Go on?')) return;
        setSaving(true);
        setProblem(null);
        try {
            const res = await studioWrite('/api/rules', 'POST', JSON.stringify({ id, mode, create: !data.teamFile }));
            const answer = await res.json().catch(() => ({}));
            if (res.ok) setDiff(answer.diff || null);
            else setProblem(answer.error ?? `HTTP ${res.status}`);
        } catch (e) {
            setProblem(e instanceof Error ? e.message : String(e));
        } finally {
            setSaving(false);
        }
        reload();
    };
    return <TeamRulesCard data={data} canWrite={hasStudioKey()} saving={saving} problem={problem} diff={diff} onSet={save} />;
};
