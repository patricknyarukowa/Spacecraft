import baseConfig from '../../../eslint.config.mjs';

// The engine is framework-agnostic (PLAN section 7.5): no Angular, so it can be unit-tested in Node and reused.
const eslintConfig = [
  ...baseConfig,
  {
    files: ['**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@angular/*', '@ionic/*'],
              message: 'The planner engine must not depend on a UI framework.',
            },
          ],
        },
      ],
    },
  },
];

export default eslintConfig;
