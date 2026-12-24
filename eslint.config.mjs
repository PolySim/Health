import js from '@eslint/js'
import tseslint from 'typescript-eslint'
export default [
  { ignores: ['.output/**', '.nitro/**', '.tanstack/**', 'src/routeTree.gen.ts', 'playwright-report/**'] },
  { ...js.configs.recommended, files: ['**/*.ts', '**/*.tsx'] },
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  // Les schémas rejettent explicitement les caractères de contrôle.
  { files: ['scripts/ciqual.ts', 'src/server/workspace-schema.ts'], rules: { 'no-control-regex': 'off' } },
]
