import { execFileSync } from 'child_process';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { HallucinatedImportsGate } from './index.js';

const made: string[] = [];
afterEach(() => { for (const dir of made.splice(0)) fs.removeSync(dir); });

/** A repository holding these files, and what the gate says of it: findings, and notes. */
async function check(files: Record<string, string>): Promise<{ findings: string[]; notes: string[] }> {
    const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'used-elsewhere-')));
    made.push(cwd);
    for (const [file, text] of Object.entries(files)) fs.outputFileSync(path.join(cwd, file), text);
    execFileSync('git', ['init', '-q'], { cwd });
    execFileSync('git', ['add', '-A'], { cwd });
    const found = await new HallucinatedImportsGate().run({ cwd });
    const named = (advisory: boolean) => found.filter(f => !!f.advisory === advisory).map(f => /'([^']+)'/.exec(f.title)![1]).sort();
    return { findings: named(false), notes: named(true) };
}

describe('imports a manifest does not explain', () => {
    it('Java: silent where another file imports from there, a note where none does', async () => {
        const pom = '<project><groupId>com.shop</groupId><dependencies><dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-web</artifactId></dependency></dependencies></project>';
        expect(await check({
            'pom.xml': pom,
            // spring-web is a dependency of the starter: importable, and named in no manifest.
            'src/main/java/com/shop/A.java': 'package com.shop;\nimport org.springframework.web.bind.annotation.GetMapping;\nimport org.w3c.dom.Document;\nimport org.fakelib.http.Client;\nclass A {}\n',
            'src/main/java/com/shop/B.java': 'package com.shop;\nimport org.springframework.web.bind.annotation.PostMapping;\nclass B {}\n',
        })).toEqual({ findings: [], notes: ['org.fakelib.http.Client'] });
    });

    it('C#: silent for a namespace the project declares or uses elsewhere, a note otherwise', async () => {
        const use = (...names: string[]) => names.map(name => `using ${name};\n`).join('');
        expect(await check({
            'Shop.csproj': '<Project><ItemGroup><PackageReference Include="taglib-sharp" Version="1.0.0" /></ItemGroup></Project>',
            'Api/A.cs': `${use('Shop.Billing.Invoices', 'TagLib.Id3v2', 'Fake.Clients')}namespace Shop.Api;\nclass A {}\n`,
            'Api/B.cs': 'namespace Shop.Api\n{\n\tusing\tTagLib.Id3v2;\n\tclass B {}\n}\n',
            'src/Money.cs': 'namespace Shop.Billing.Invoices;\nclass Money {}\n',
        })).toEqual({ findings: [], notes: ['Fake.Clients'] });
    });

    it('Ruby: silent for a gem of the same repository or one used elsewhere; a missing relative file is still a finding', async () => {
        expect(await check({
            Gemfile: "source 'https://rubygems.org'\ngem 'rack'\n",
            'shop-core/lib/shop/money.rb': "require 'concurrent/map'\n",
            'shop-api/lib/shop/api.rb': "require 'shop/money'\nrequire 'concurrent/array'\nrequire 'fake_gem'\nrequire_relative 'missing'\nrequire_relative \"adapters/#{name}\"\nrequire_relative 'gone' # not #{built} at run time\n",
        })).toEqual({ findings: ['gone', 'missing'], notes: ['fake_gem'] });
    });

    it('Rust: a dependency declared for one platform is declared', async () => {
        expect(await check({
            'Cargo.toml': "[package]\nname = \"shop\"\n\n[target.'cfg(windows)'.dependencies.winapi-util]\nversion = \"0.1\"\n",
            'src/main.rs': 'use winapi_util::file;\nuse fakecrate::Thing;\nfn main() {}\n',
        })).toEqual({ findings: ['fakecrate'], notes: [] });
    });
});
