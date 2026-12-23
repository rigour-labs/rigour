import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PatternIndexer } from './indexer.js';

let repo: string;
beforeEach(() => { repo = fs.mkdtempSync(path.join(os.tmpdir(), 'index-lang-')); });
afterEach(() => fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

/** What the index says a file declares: `kind Class.name line-end`, and `hidden` for what other files cannot use. */
async function declares(file: string, text: string): Promise<string[]> {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
    const { patterns } = await new PatternIndexer(repo).buildIndex();
    return patterns.filter(p => p.file === file).map(p => `${p.type} ${p.container ? `${p.container}.` : ''}${p.name} ${p.line}-${p.endLine}${p.exported ? '' : ' hidden'}`);
}

describe('what the index reads in each language', () => {
    it('TypeScript: methods with their class, arrow members, and what an export list gives out; no constructor, accessor or promise', async () => {
        expect(await declares('src/ledger.ts', `class Ledger {
    private rows: number[] = [];
    constructor(private id: string) { this.rows = []; }
    get size() { return this.rows.length; }
    addEntry(cents: number): void {
        this.rows.push(cents);
    }
    private audit() { return this.rows; }
    #secret() { return 1; }
    onChange = () => { this.audit(); };
    abstractOne?(): void;
}
function helper() { return 1; }
function inner() { return 2; }
export { Ledger, helper as money };
`)).toEqual(['class Ledger 1-12', 'method Ledger.addEntry 5-7', 'method Ledger.audit 8-8 hidden', 'method Ledger.secret 9-9 hidden', 'method Ledger.onChange 10-10', 'function helper 13-13', 'function inner 14-14 hidden']);
    });

    it('CommonJS and the other JavaScript extensions', async () => {
        expect(await declares('tools/a.cjs', 'function plain() { return 1; }\nexports.named = function () { return 2; };\nQueue.prototype.push = function (x) { return x; };\nmodule.exports = { plain };\n'))
            .toEqual(['function plain 1-1', 'function named 2-2', 'method Queue.push 3-3 hidden']);
        for (const ext of ['mjs', 'mts', 'cts', 'jsx']) expect(await declares(`tools/b.${ext}`, 'export function build() { return 1; }\n'), ext).toEqual(['function build 1-1']);
    });

    it('Vue and Svelte: the script blocks, on their own lines', async () => {
        const page = (script: string) => `<template>\n  <p>function notCode() {}</p>\n</template>\n<script setup lang="ts">\n${script}\n</script>\n<style>a { color: red }</style>\n`;
        expect(await declares('ui/Price.vue', page('const show = (n: number) => {\n  return n;\n}'))).toEqual(['function show 5-7 hidden']);
        expect(await declares('ui/Price.svelte', page('export function show(n: number) { return n; }'))).toEqual(['function show 5-5']);
    });

    it('Python: methods, signatures over several lines, decorators; not a local function, an overload or a dunder', async () => {
        expect(await declares('app/store.py', `class Store:
    """Keeps things."""

    def __init__(self, path):
        self.path = path

    @overload
    def read(self, key: str) -> str: ...

    @cached
    async def read(
        self,
        key: str = "def fake():",
    ) -> str:
        def inner(x):
            return x
        # def commented(): pass
        return inner(key)

    def _load(self):
        return 1


def top_level(a, b): return a + b

MAX_ROWS = 10
`)).toEqual(['class Store 1-19', 'method Store.read 11-18', 'method Store._load 20-21 hidden', 'function top_level 24-24', 'constant MAX_ROWS 26-26'].map(l => l.replace('1-19', '1-21')));
    });

    it('Ruby: methods, singleton methods, private ones and modules; not what a heredoc, a comment or a regular expression holds', async () => {
        expect(await declares('app/models/order.rb', `module Shop
  class Order < Base
    PATTERN = /\\A
      "(.*)
    /x

    def initialize(id)
      @id = id
    end

    # Cents as dollars.
    def total_text(cents)
      return "#{"-" if cents < 0}#{cents}" if cents
      <<~TEXT
        def fake
        end
      TEXT
    end

    def self.find_open; where(open: true); end

    def short = 1

    private
      def recount!
        1
      end
  end
end
`)).toEqual(['class Order 2-28', 'method Order.total_text 12-18', 'method Order.find_open 20-20', 'method Order.short 22-22', 'method Order.recount! 25-27 hidden']);
    });

    it('PHP: functions, classes, interfaces, traits and their methods, inside <?php only', async () => {
        expect(await declares('app/Money.php', `<p>function html() {}</p>
<?php
namespace App;

/** Rounds. */
function round_cents(int $c): int { return $c; }

interface Priced { public function price(): int; }

trait Discounts {
    protected function discount($c) { return $c - 1; }
}

final class Money implements Priced {
    public function __construct(private int $c) {}
    #[Pure]
    public static function parse(string $text = 'function x() {'): static
    {
        $f = function ($a) { return $a; };
        return new static($f(1));
    }
}
return new class extends Migration { public function up(): void { run(); } };
`)).toEqual(['function round_cents 6-6', 'interface Priced 8-8', 'class Discounts 10-12', 'method Discounts.discount 11-11 hidden', 'class Money 14-22', 'method Money.parse 17-21', 'method (anonymous).up 23-23 hidden']);
    });

    it('Java, Kotlin and C#: the methods of each class, and not a call, a block or a constructor', async () => {
        expect(await declares('src/main/java/Owner.java', `public class Owner extends Person {
	public Owner(int id) { super(id); }
	@Override
	public List<Pet> findPets(String name, int max) throws IOException {
		if (max > 0) { return find(name); }
		pets.forEach(p -> { run(p); });
		return new ArrayList<>() { public int size() { return 0; } };
	}
	abstract void later();
	private static class Row { int width() { return 1; } }
}
`)).toEqual(['class Owner 1-11', 'method Owner.findPets 4-8', 'method (anonymous).size 7-7 hidden', 'class Row 10-10 hidden', 'method Row.width 10-10 hidden']);
        expect(await declares('src/Text.kt', `data class Row(val id: Int)
fun <T> List<T>.second(): T = this[1]

class Text {
    private fun hidden() = 1
    fun trimmed(value: String): String {
        return value.trim()
    }
}
`)).toEqual(['class Row 1-1', 'function second 2-2', 'class Text 4-9', 'method Text.hidden 5-5 hidden', 'method Text.trimmed 6-8']);
        expect(await declares('Api/Users.cs', `public class Users<T> where T : class, new() {
    public Users(string id) : base(id) { }
    public async Task<int> CountAsync(string name) {
        using (var x = Open(name)) { return x.Count; }
    }
    public string Name(int id) => Find(id).Name;
    internal void Hide() { }
}
`)).toEqual(['class Users 1-8', 'method Users.CountAsync 3-5', 'method Users.Name 6-6', 'method Users.Hide 7-7 hidden']);
    });

    it('Go and Rust: methods with their type, generics, parameters over several lines', async () => {
        expect(await declares('pkg/list.go', `package pkg

type Set[T comparable] struct {
	items map[T]struct{}
}

func (s *Set[T]) Add(
	item T,
) (map[string]interface{}, error) {
	return nil, nil
}

func Map[T, U any](xs []T, f func(T) U) []U { return nil }
func unexported() int { return 1 }
`)).toEqual(['method Set.Add 7-11', 'function Map 13-13', 'function unexported 14-14 hidden', 'struct Set 3-5']);
        expect(await declares('lib/money.rs', `pub fn cents<T: Into<i64>>(v: T) -> i64 { v.into() }

impl fmt::Display for Money {
    fn show(&self, f: &mut Formatter<'_>) -> Result { write!(f, "}}") }
}

#[cfg(test)]
mod tests {
    fn helper() { }
}
`)).toEqual(['function cents 1-1', 'method Money.show 4-4 hidden']);
    });
});
