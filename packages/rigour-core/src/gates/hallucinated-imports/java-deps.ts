/**
 * Which Java and Kotlin imports a project's declared dependencies account for. A Maven groupId is often longer than
 * the package root its jar uses: `org.hibernate.orm` ships `org.hibernate.annotations.ColumnDefault`, and
 * `com.fasterxml.jackson.core` ships `com.fasterxml.jackson.databind`. And a Gradle project may declare its
 * dependencies in a version catalog (`gradle/libs.versions.toml`) rather than in build.gradle.
 */
import fs from 'fs-extra';
import path from 'path';

/**
 * Groups whose jars use a package root two segments long, which the parent rule below cannot reach without letting a
 * whole organisation's namespace through (`com.google.*`, `org.springframework.*`).
 */
const SHORT_PACKAGE_ROOTS: Record<string, string[]> = {
    'org.hibernate.orm': ['org.hibernate'],
    'com.google.guava': ['com.google.common', 'com.google.thirdparty'],
    'com.google.code.gson': ['com.google.gson'],
};

/**
 * Three-segment parents a vendor shares among many unrelated projects (`com.google.android.material` and every other
 * Android library, `org.apache.maven.plugins` and every plugin): a group under one never vouches for its siblings.
 */
const SHARED_PARENTS = new Set(['com.google.android', 'com.google.cloud', 'com.google.api', 'com.google.code', 'org.apache.maven', 'org.apache.commons']);
const SHARED_ROOTS = ['org.springframework'];

function sharedParent(parent: string): boolean {
    return SHARED_PARENTS.has(parent) || SHARED_ROOTS.some(root => parent === root || parent.startsWith(`${root}.`));
}

/**
 * An import a declared group accounts for: one under the group itself; one under the group's parent when that parent
 * is still three or more segments (`com.fasterxml.jackson.core` → `com.fasterxml.jackson.*`), never an organisation's
 * whole namespace (`com.google`, `org.springframework`, `io.github`) nor a vendor's shared one (SHARED_PARENTS); or one under a known package root of the group.
 */
export function declaredByGroup(importPath: string, groups: Set<string>): boolean {
    const under = (root: string) => importPath === root || importPath.startsWith(`${root}.`);
    for (const group of groups) {
        if (under(group)) return true;
        const parent = group.split('.').slice(0, -1);
        if (parent.length >= 3 && !sharedParent(parent.join('.')) && under(parent.join('.'))) return true;
        if ((SHORT_PACKAGE_ROOTS[group] ?? []).some(under)) return true;
    }
    return false;
}

/** The groups a Gradle version catalog declares (`module = "g:a"`, `group = "g"`, or `"g:a:v"`), in `dir`'s gradle folder. */
export function versionCatalogGroups(dir: string): string[] {
    const file = path.join(dir, 'gradle', 'libs.versions.toml');
    let text: string;
    try {
        text = fs.readFileSync(file, 'utf-8');
    } catch {
        return [];
    }
    const groups = new Set<string>();
    for (const m of text.matchAll(/\b(?:module|group)\s*=\s*"([\w.-]+)(?::[^"]*)?"/g)) groups.add(m[1]);
    for (const m of text.matchAll(/=\s*"([\w.-]+\.[\w.-]+):[\w.-]+:[^"]+"/g)) groups.add(m[1]);
    return [...groups];
}
