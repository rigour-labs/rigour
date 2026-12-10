import { describe, expect, it } from 'vitest';
import { declaredByGroup } from './java-deps.js';

const by = (...groups: string[]) => (importPath: string) => declaredByGroup(importPath, new Set(groups));

describe('declaredByGroup', () => {
    it('accepts an import under the group, under a parent of three or more segments, or under a known package root', () => {
        expect(by('com.fasterxml.jackson.core')('com.fasterxml.jackson.databind.ObjectMapper')).toBe(true);
        expect(by('org.hibernate.orm')('org.hibernate.annotations.ColumnDefault')).toBe(true);
        expect(by('com.google.guava')('com.google.common.collect.ImmutableList')).toBe(true);
        expect(by('org.springframework.boot')('org.springframework.boot.SpringApplication')).toBe(true);
    });

    it('never lets an organisation\'s whole namespace through a declared group', () => {
        expect(by('com.google.guava')('com.google.fakelib.Foo')).toBe(false);
        expect(by('org.springframework.boot')('org.springframework.fakelib.Foo')).toBe(false);
        expect(by('org.apache.commons')('org.apache.fakelib.Foo')).toBe(false);
        expect(by('io.github.someone')('io.github.other.Foo')).toBe(false);
        expect(by('org.hibernate.orm')('org.hibernatez.fake.Invented')).toBe(false);
    });
});
