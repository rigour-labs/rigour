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

/** Words that say who hosts a library, not what it is: `com.googlecode.x`, `io.github.y`. */
const HOST_WORDS = new Set(['com', 'org', 'net', 'io', 'dev', 'java', 'google', 'googlecode', 'github', 'gitlab', 'sourceforge', 'apache', 'eclipse', 'maven', 'spring', 'springframework', 'android', 'kotlin']);
const words = (name: string) => name.toLowerCase().split(/[-._]/).filter(Boolean);

/**
 * An import a declared `group:artifact` accounts for though the group is not the package's: a jar may use any package
 * root it likes. Either the artifact's own words are the import's, in order (`commons-io` → `org.apache.commons.io`,
 * `joda-time` → `org.joda.time`, `junit:junit` → `org.junit`), or the import's organisation is named in a library that
 * another one publishes (`com.googlecode.owasp-java-html-sanitizer` → `org.owasp.html`).
 */
function declaredByArtifact(importPath: string, group: string, artifact: string): boolean {
    const segments = importPath.toLowerCase().split('.');
    const named = words(artifact);
    if (named.length > 1 || group === artifact) {
        if (segments.some((_, i) => i > 0 && named.every((word, j) => segments[i + j] === word))) return true;
    }
    const organisation = segments[1] ?? '';
    if (organisation.length < 4 || HOST_WORDS.has(organisation) || group.toLowerCase().split('.')[1] === organisation) return false;
    return [...words(group), ...named].includes(organisation);
}

/**
 * An import a declared group accounts for: one under the group itself; one under the group's parent when that parent
 * is still three or more segments (`com.fasterxml.jackson.core` → `com.fasterxml.jackson.*`), never an organisation's
 * whole namespace (`com.google`, `org.springframework`, `io.github`) nor a vendor's shared one (SHARED_PARENTS); or one under a known package root of the group.
 * A declaration written `group:artifact` also counts by its artifact.
 */
export function declaredByGroup(importPath: string, groups: Set<string>): boolean {
    const under = (root: string) => importPath === root || importPath.startsWith(`${root}.`);
    for (const declared of groups) {
        const [group, artifact] = declared.split(':');
        if (artifact && declaredByArtifact(importPath, group, artifact)) return true;
        if (under(group)) return true;
        const parent = group.split('.').slice(0, -1);
        if (parent.length >= 3 && !sharedParent(parent.join('.')) && under(parent.join('.'))) return true;
        if ((SHORT_PACKAGE_ROOTS[group] ?? []).some(under)) return true;
    }
    return false;
}

/** What a Gradle version catalog declares (`module = "g:a"`, `group = "g"`, or `"g:a:v"`), as groups and `group:artifact`, in `dir`'s gradle folder. */
export function versionCatalogGroups(dir: string): string[] {
    const file = path.join(dir, 'gradle', 'libs.versions.toml');
    let text: string;
    try {
        text = fs.readFileSync(file, 'utf-8');
    } catch {
        return [];
    }
    const groups = new Set<string>();
    const add = (group: string, artifact?: string) => {
        groups.add(group);
        if (artifact) groups.add(`${group}:${artifact}`);
    };
    for (const m of text.matchAll(/\b(?:module|group)\s*=\s*"([\w.-]+)(?::([\w.-]+))?"(?:\s*,\s*name\s*=\s*"([\w.-]+)")?/g)) add(m[1], m[2] ?? m[3]);
    for (const m of text.matchAll(/=\s*"([\w.-]+):([\w.-]+):[^"]+"/g)) add(m[1], m[2]);
    return [...groups];
}

/** Every group a pom.xml names, and each `group:artifact` where the two stand together. */
export function mavenDeclarations(pom: string): string[] {
    return [...pom.matchAll(/<groupId>\s*([^<\s]+)\s*<\/groupId>(?:\s*<artifactId>\s*([^<\s]+)\s*<\/artifactId>)?/g)].flatMap(m => (m[2] ? [m[1], `${m[1]}:${m[2]}`] : [m[1]]));
}
