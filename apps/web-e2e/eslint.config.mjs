import playwright from 'eslint-plugin-playwright';
import baseConfig from '../../eslint.config.mjs';

const eslintConfig = [
  playwright.configs['flat/recommended'],
  ...baseConfig,
  {
    files: ['**/*.ts', '**/*.js'],
    rules: {
      // Shared helpers that assert (support/axe.ts, accessibility.spec.ts) count as assertions.
      'playwright/expect-expect': [
        'warn',
        { assertFunctionNames: ['expect', 'expectNoAxeViolations', 'expectPageAccessible'] },
      ],
    },
  },
];

export default eslintConfig;
