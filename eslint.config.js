import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const PLUGIN_IMPORT_BAN = {
  patterns: [
    { group: ['@unagent/kernel', '@unagent/kernel/*'], message: 'Plugins depend on @unagent/contracts, never on the kernel implementation.' },
    { group: ['@unagent/plugin-*'], message: 'Plugins must not import other plugins; share contracts instead.' },
  ],
};

export default tseslint.config(
  { ignores: ['**/node_modules/**', 'coverage/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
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
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [{ regex: '^(?!node:|@unagent/contracts$|\\.)', message: 'Zero-dependency layer: only node: builtins, @unagent/contracts and relative imports.' }],
      }],
    },
  },
);
