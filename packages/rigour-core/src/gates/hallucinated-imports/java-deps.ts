/**
 * Which Java and Kotlin imports a project's declared dependencies account for. A Maven groupId is often longer than
 * the package root its jar uses: `org.hibernate.orm` ships `org.hibernate.annotations.ColumnDefault`, and
 * `com.fasterxml.jackson.core` ships `com.fasterxml.jackson.databind`. And a Gradle project may declare its
 * dependencies in a version catalog (`gradle/libs.versions.toml`) rather than in build.gradle.
 */
import fs from 'fs-extra';
import path from 'path';

/**
 * An import a declared group accounts for: one under the group itself, or, for a group of three or more segments,
 * one under the group's parent (`org.hibernate.orm` → `org.hibernate.*`), never a bare top-level domain.
 */
export function declaredByGroup(importPath: string, groups: Set<string>): boolean {
    for (const group of groups) {
        if (importPath === group || importPath.startsWith(`${group}.`)) return true;
        const parts = group.split('.');
        if (parts.length >= 3 && importPath.startsWith(`${parts.slice(0, -1).join('.')}.`)) return true;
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
