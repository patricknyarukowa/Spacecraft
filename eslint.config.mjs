import nx from '@nx/eslint-plugin';

/**
 * Workspace lint rules.
 * - Module boundaries (PLAN §3): the planner engine stays framework-free, UI never reaches into data access,
 *   and admin code is only importable by the web app. Together with lazy routes this keeps Three.js out of
 *   the landing/auth bundles.
 * - Security: Angular's sanitisation must not be bypassed (CLAUDE.md §7). `bypassSecurityTrust*` and
 *   `[innerHTML]` need a reviewed, documented eslint-disable with justification.
 */
const eslintConfig = [
  ...nx.configs['flat/base'],
  ...nx.configs['flat/typescript'],
  ...nx.configs['flat/javascript'],
  {
    ignores: [
      '**/dist',
      '**/out-tsc',
      '**/vite.config.*.timestamp*',
      '**/vitest.config.*.timestamp*',
      '**/android/**',
      '**/tools/openapi/**',
    ],
  },
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx'],
    rules: {
      '@nx/enforce-module-boundaries': [
        'error',
        {
          enforceBuildableLibDependency: true,
          allow: ['^.*/eslint(\\.base)?\\.config\\.[cm]?[jt]s$'],
          depConstraints: [
            {
              sourceTag: 'type:app',
              onlyDependOnLibsWithTags: [
                'type:feature',
                'type:state',
                'type:data-access',
                'type:ui',
                'type:engine',
                'type:models',
                'type:util',
              ],
            },
            {
              sourceTag: 'type:feature',
              onlyDependOnLibsWithTags: [
                'type:feature',
                'type:state',
                'type:data-access',
                'type:ui',
                'type:engine',
                'type:models',
                'type:util',
              ],
            },
            {
              sourceTag: 'type:state',
              onlyDependOnLibsWithTags: ['type:data-access', 'type:models', 'type:util'],
            },
            { sourceTag: 'type:data-access', onlyDependOnLibsWithTags: ['type:models', 'type:util'] },
            {
              sourceTag: 'type:engine',
              onlyDependOnLibsWithTags: ['type:engine', 'type:models', 'type:util'],
            },
            { sourceTag: 'type:ui', onlyDependOnLibsWithTags: ['type:util'] },
            { sourceTag: 'type:models', onlyDependOnLibsWithTags: [] },
            { sourceTag: 'type:util', onlyDependOnLibsWithTags: [] },
            { sourceTag: 'scope:mobile', notDependOnLibsWithTags: ['scope:admin', 'scope:web'] },
            {
              sourceTag: 'scope:shared',
              notDependOnLibsWithTags: ['scope:admin', 'scope:web', 'scope:mobile'],
            },
          ],
        },
      ],
    },
  },
  {
    files: ['**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'MemberExpression[property.name=/^bypassSecurityTrust/]',
          message:
            'Bypassing Angular sanitisation is banned unless reviewed; document the justification and disable this rule inline.',
        },
        {
          selector: "Property[key.name='innerHTML'], Literal[value=/\\[innerHTML\\]/]",
          message:
            'innerHTML bindings are banned unless reviewed; use text bindings or a sanitised component.',
        },
      ],
      'no-restricted-globals': [
        'error',
        {
          name: 'localStorage',
          message: 'Never store tokens or personal data in localStorage (CLAUDE.md §7).',
        },
      ],
    },
  },
  {
    files: ['**/*.html'],
    rules: {
      '@angular-eslint/template/no-inline-styles': 'off',
    },
  },
];

export default eslintConfig;
