import { describe, expect, it } from 'vitest';
import { declaredByGroup, mavenDeclarations } from './java-deps.js';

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

    it('never lets a vendor\'s shared parent vouch for its siblings', () => {
        expect(by('com.google.android.material')('com.google.android.fakelib.Widget')).toBe(false);
        expect(by('com.google.code.findbugs')('com.google.code.fakelib.Thing')).toBe(false);
        expect(by('org.apache.maven.plugins')('org.apache.maven.fakelib.Mojo')).toBe(false);
        expect(by('org.springframework.boot.experimental')('org.springframework.boot.fakelib.Foo')).toBe(false);
        // The group's own packages still count, and a parent no vendor shares still vouches.
        expect(by('com.google.android.material')('com.google.android.material.button.MaterialButton')).toBe(true);
        expect(by('com.fasterxml.jackson.core')('com.fasterxml.jackson.databind.ObjectMapper')).toBe(true);
    });

    it('accepts a package root that only the artifact names', () => {
        // Seen on keycloak: declared in the module's own pom.xml, and reported as an import that does not resolve.
        expect(by('com.googlecode.owasp-java-html-sanitizer:owasp-java-html-sanitizer')('org.owasp.html.PolicyFactory')).toBe(true);
        expect(by('commons-io:commons-io')('org.apache.commons.io.FileUtils')).toBe(true);
        expect(by('joda-time:joda-time')('org.joda.time.DateTime')).toBe(true);
        expect(by('junit:junit')('org.junit.Test')).toBe(true);
    });

    it('never lets an artifact vouch for a package it does not name', () => {
        expect(by('com.googlecode.owasp-java-html-sanitizer:owasp-java-html-sanitizer')('org.apache.fakelib.Foo')).toBe(false);
        expect(by('commons-io:commons-io')('org.apache.commons.lang3.StringUtils')).toBe(false);
        expect(by('com.google.guava:guava')('com.google.fakelib.Foo')).toBe(false);
        expect(by('org.springframework.boot:spring-boot-starter-web')('org.springframework.fakelib.Foo')).toBe(false);
        expect(by('org.hibernate.orm:hibernate-core')('org.hibernatez.fake.Invented')).toBe(false);
        expect(by('org.example:core')('org.fake.core.Foo')).toBe(false);
    });
});

describe('mavenDeclarations', () => {
    it('names each group, with its artifact where one follows', () => {
        expect(mavenDeclarations('<parent><groupId>org.a</groupId></parent><dependency>\n  <groupId>junit</groupId>\n  <artifactId>junit</artifactId>\n</dependency>')).toEqual(['org.a', 'junit', 'junit:junit']);
    });
});
