import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';
import { boundaries } from './apps/web/eslint/boundaries.js';

export default tseslint.config(
  {
    ignores: [
      'reports/**',
      '.stryker-tmp/**',
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      'packages/contracts/src/generated/**',
      '**/playwright-report/**',
      '**/test-results/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    languageOptions: { globals: { ...globals.node } },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-restricted-syntax': ['error', { selector: 'ExportDefaultDeclaration', message: 'Use named exports.' }],
    },
  },
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { 'react-hooks': reactHooks },
    rules: { ...reactHooks.configs.recommended.rules },
  },
  {
    // Web layers and feature modules (app -> pages -> features -> shared -> models; a feature is
    // used from outside only through features/<name>/index.ts). See apps/web/eslint/boundaries.js.
    files: ['apps/web/src/**/*.{ts,tsx}'],
    plugins: { web: { rules: { boundaries } } },
    rules: { 'web/boundaries': 'error' },
  },
  {
    // Web layers: only shared/api and the api modules of the features call the server; components
    // and pages use their hooks (TanStack Query) instead of requesting directly.
    files: ['apps/web/src/**/*.{ts,tsx}'],
    ignores: [
      'apps/web/src/shared/api/**',
      'apps/web/src/features/*/api.ts',
      'apps/web/src/features/*/api/**',
      'apps/web/src/features/auth/session.ts',
      'apps/web/src/**/*.test.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/shared/api/client.ts'],
              importNames: ['request', 'setAuthHooks'],
              message:
                'Call the server from shared/api or a feature api module (features/*/api), not from a component.',
            },
          ],
        },
      ],
    },
  },
  {
    // Service layers: all SQL lives in repositories/ (docs/02-architecture.md#decisions, D2).
    files: ['services/*/src/**/*.ts', 'templates/service/src/**/*.ts'],
    ignores: ['**/repositories/**', '**/*.test.ts', '**/*.itest.ts', '**/test-support/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['drizzle-orm', 'drizzle-orm/*', 'pg', 'pg-copy-streams'],
              message: 'Database access belongs in repositories/: call a repository function instead.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['**/*.config.{js,ts}', 'eslint.config.js'],
    rules: { 'no-restricted-syntax': 'off' },
  },
  {
    // k6 runs these, not Node: the scenario is the default export.
    files: ['tests/load/*.js'],
    languageOptions: { globals: { __ENV: 'readonly' } },
    rules: { 'no-restricted-syntax': 'off' },
  },
  prettier,
);
