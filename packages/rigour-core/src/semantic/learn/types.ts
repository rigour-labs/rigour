/**
 * Rules learned from a fix: a before/after pair turned into a check.
 *
 * A learned rule is data (`.rigour/rules/<id>.json`), reviewed in pull
 * requests like code. It is kept only when it fires on the code before the
 * fix, is silent on the fixed code, and fires on few other places in the
 * repository; the validation that proved this is stored with it.
 */
import { z } from 'zod';

/** How a call is recognised: by its name, the declaration it resolves to, or its exact text. */
export const CalleeMatcherSchema = z.object({
    level: z.enum(['name', 'declaration', 'text']),
    key: z.string().min(1),
});

/** Narrows a rule to one function in one file: a regression guard for the fixed code. */
export const ScopeSchema = z.object({
    file: z.string().min(1),
    fn: z.string().min(1),
});

export const RequireOptionSchema = z.object({
    template: z.literal('require-option'),
    callee: CalleeMatcherSchema,
    argIndex: z.number().int().min(0),
    property: z.string().min(1),
    value: z.string().optional(),
    scope: ScopeSchema.optional(),
});

export const RequireGuardSchema = z.object({
    template: z.literal('require-guard'),
    callee: CalleeMatcherSchema,
    property: z.string().min(1),
    guard: z.string().min(1),
    /** Apply only where the call's other arguments mention `guard` (e.g. the body carries it). */
    appliesWhenArgsMention: z.boolean(),
    scope: ScopeSchema.optional(),
});

export const LearnedPatternSchema = z.discriminatedUnion('template', [RequireOptionSchema, RequireGuardSchema]);

export const LearnedRuleSchema = z.object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
    version: z.literal(1),
    pattern: LearnedPatternSchema,
    message: z.string(),
    severity: z.enum(['low', 'medium', 'high']),
    /**
     * Whether a finding blocks (review verdict, stop hook, push gate). Learned rules start as advice: a rule
     * proves itself on one fix, so it earns blocking when a person turns it on (`rigour learn --block`).
     */
    blocking: z.boolean().optional(),
    /**
     * The repository folder the rule applies to. By default: the whole repository for a call matched by the
     * declaration it resolves to (the same API wherever it is called), when the rule holds there at the fix; else the
     * package where the fix happened (the nearest folder with a package.json, else the fixed file's top-level folder),
     * since a fix proves a rule matched by name for its own module, not for every same-named call in a monorepo.
     * Absent (the whole repository, rules saved before this field, or `rigour learn --within .`): everywhere.
     */
    within: z.string().min(1).optional(),
    source: z.object({
        commit: z.string().optional(),
        file: z.string(),
        function: z.string(),
    }),
    validation: z.object({
        firesBefore: z.number().int(),
        firesAfter: z.number().int(),
        maxHits: z.number().int(),
        repoHits: z.array(z.string()),
    }),
});

export type CalleeMatcher = z.infer<typeof CalleeMatcherSchema>;
export type LearnedPattern = z.infer<typeof LearnedPatternSchema>;
export type LearnedRule = z.infer<typeof LearnedRuleSchema>;
