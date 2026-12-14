// Every variable the Compose files read is named in .env.example, set or commented out with who
// sets it (specs/containerization.md#environment-variables). Fails when a new `${NAME}` is added
// to a Compose file and forgotten in the example.
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(import.meta.dirname, '..');

const composeFiles = [
  join(ROOT, 'compose.yaml'),
  ...readdirSync(join(ROOT, 'infra/compose'))
    .filter((name) => name.endsWith('.yml'))
    .map((name) => join(ROOT, 'infra/compose', name)),
];

/** Names in `${NAME}`, `${NAME:-default}`, `${NAME:?message}` and so on. */
export function composeVariables(text: string): Set<string> {
  return new Set([...text.matchAll(/(?<!\$)\$\{([A-Z_][A-Z0-9_]*)/g)].map((m) => m[1] ?? ''));
}

/** Names of `NAME=` lines, also when commented out as `# NAME=`. */
export function exampleVariables(text: string): Set<string> {
  return new Set([...text.matchAll(/^(?:#\s*)?([A-Z_][A-Z0-9_]*)=/gm)].map((m) => m[1] ?? ''));
}

describe('.env.example', () => {
  it('parses the forms used in the files', () => {
    expect([...composeVariables("- '127.0.0.1:${PG_PORT:-5432}:5432' ${A:?set A} $${NOT_ME} ${B}")]).toEqual([
      'PG_PORT',
      'A',
      'B',
    ]);
    expect([...exampleVariables('A=1\n# B=\n#   not a name\n# C is described here\nD=')]).toEqual(['A', 'B', 'D']);
  });

  it('names every variable of the Compose files', () => {
    const example = exampleVariables(readFileSync(join(ROOT, '.env.example'), 'utf8'));
    const missing = composeFiles.flatMap((file) =>
      [...composeVariables(readFileSync(file, 'utf8'))]
        .filter((name) => !example.has(name))
        .map((name) => `${name} (${file.slice(ROOT.length + 1)})`),
    );
    expect(missing).toEqual([]);
  });
});
