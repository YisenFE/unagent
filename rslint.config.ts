import { defineConfig, globalIgnores, js, ts } from '@rslint/core';

const PLUGIN_IMPORT_BAN = {
  patterns: [
    { group: ['@unagent/kernel', '@unagent/kernel/*'], message: 'Plugins depend on @unagent/contracts, never on the kernel implementation.' },
    { group: ['@unagent/plugin-*'], message: 'Plugins must not import other plugins; share contracts instead.' },
  ],
};

const ZERO_DEP_BAN = {
  patterns: [{ regex: '^(?!node:|@unagent/contracts$|\\.)', message: 'Zero-dependency layer: only node: builtins, @unagent/contracts and relative imports.' }],
};

export default defineConfig([
  globalIgnores(['**/node_modules/**', 'coverage/**']),
  js.configs.recommended,
  ts.configs.recommended,
  {
    languageOptions: {
      parserOptions: { project: ['./tsconfig.json'], tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      'max-lines': ['warn', { max: 300, skipBlankLines: true, skipComments: true }],
      complexity: ['warn', 15],
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['plugins/*/src/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', PLUGIN_IMPORT_BAN] },
  },
  {
    files: ['packages/kernel/src/**/*.ts', 'packages/contracts/src/**/*.ts', 'packages/protocol/src/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', ZERO_DEP_BAN] },
  },
]);
