// Writes Markdown for the summary page of a CI run ($GITHUB_STEP_SUMMARY), so a run shows its
// figures without opening the logs:
//   node scripts/ci-summary.ts tests "<title>" <junit.xml>...   tests passed, failed, skipped, time
//   node scripts/ci-summary.ts lint <eslint.json>              files, errors, warnings, the first problems
import { existsSync, readFileSync } from 'node:fs';

const attr = (tag: string, name: string): number => Number(new RegExp(`\\b${name}="([\\d.]+)"`).exec(tag)?.[1] ?? 0);

function tests(title: string, files: readonly string[]): string {
  const rows: string[] = [];
  const failed: string[] = [];
  let total = { tests: 0, failures: 0, skipped: 0, time: 0 };
  for (const file of files.filter((f) => existsSync(f))) {
    const xml = readFileSync(file, 'utf8');
    const root = /<testsuites\b[^>]*>/.exec(xml)?.[0] ?? '';
    const suites = [...xml.matchAll(/<testsuite\b[^>]*>/g)].map((m) => m[0]);
    const skipped = suites.reduce((n, s) => n + attr(s, 'skipped'), attr(root, 'skipped'));
    const row = {
      tests: attr(root, 'tests'),
      failures: attr(root, 'failures') + attr(root, 'errors'),
      skipped,
      time: attr(root, 'time'),
    };
    total = {
      tests: total.tests + row.tests,
      failures: total.failures + row.failures,
      skipped: total.skipped + row.skipped,
      time: total.time + row.time,
    };
    rows.push(
      `| ${file} | ${suites.length} | ${row.tests} | ${row.tests - row.failures - row.skipped} | ${row.failures} | ${row.skipped} | ${row.time.toFixed(1)} s |`,
    );
    for (const m of xml.matchAll(/<testcase\b([^>]*)>([\s\S]*?)<\/testcase>/g)) {
      if (/<(failure|error)\b/.test(m[2] ?? '')) {
        const text = (name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(m[1] ?? '')?.[1] ?? '';
        failed.push(`- ${text('classname')} › ${text('name')}`);
      }
    }
  }
  if (rows.length === 0) {
    return `## ${title}\n\nNo test report found.\n`;
  }
  const verdict = total.failures === 0 ? 'all passed' : `${total.failures} FAILED`;
  return [
    `## ${title}: ${total.tests} tests, ${verdict}`,
    '',
    '| Report | Files/suites | Tests | Passed | Failed | Skipped | Time |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...rows,
    '',
    ...(failed.length > 0 ? ['**Failed:**', ...failed.slice(0, 30), ''] : []),
  ].join('\n');
}

interface EslintFile {
  filePath: string;
  errorCount: number;
  warningCount: number;
  messages: { ruleId: string | null; message: string; line: number; severity: number }[];
}

function lint(file: string): string {
  const results = JSON.parse(readFileSync(file, 'utf8')) as EslintFile[];
  const errors = results.reduce((n, r) => n + r.errorCount, 0);
  const warnings = results.reduce((n, r) => n + r.warningCount, 0);
  const cwd = `${process.cwd()}/`;
  const problems = results.flatMap((r) =>
    r.messages.map(
      (m) =>
        `| ${r.filePath.replace(cwd, '')}:${m.line} | ${m.severity === 2 ? 'error' : 'warning'} | ${m.ruleId ?? ''} | ${m.message.replace(/\|/g, '\\|')} |`,
    ),
  );
  return [
    `## ESLint: ${results.length} files, ${errors} errors, ${warnings} warnings`,
    '',
    ...(problems.length > 0
      ? ['| Where | Severity | Rule | Problem |', '| --- | --- | --- | --- |', ...problems.slice(0, 50)]
      : ['No problems (rules: eslint.config.js, `--max-warnings 0`).']),
    '',
  ].join('\n');
}

const [command, ...args] = process.argv.slice(2);
if (command === 'tests' && args.length >= 2) {
  console.log(tests(args[0] ?? '', args.slice(1)));
} else if (command === 'lint' && args[0] !== undefined) {
  console.log(lint(args[0]));
} else {
  console.error('usage: ci-summary.ts tests "<title>" <junit.xml>... | lint <eslint.json>');
  process.exitCode = 2;
}
