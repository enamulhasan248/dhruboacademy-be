import tseslint from 'typescript-eslint';

const WRITE = '/^(create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany|\$executeRaw|\$executeRawUnsafe)$/';

export default tseslint.config(
  { ignores: ['dist/**', 'coverage/**', '*.js'] },
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      // Every write goes through withAudit()/withSystem() (Arch §8): only `tx.<model>.<write>` is allowed.
      'no-restricted-syntax': [
        'error',
        {
          selector: `CallExpression[callee.property.name=${WRITE}][callee.object.object.property.name=/^(db|prisma)$/]`,
          message: 'Write inside withAudit()/withSystem() using the tx client.',
        },
        {
          selector: `CallExpression[callee.property.name=${WRITE}][callee.object.property.name=/^(db|prisma)$/]`,
          message: 'Write inside withAudit()/withSystem() using the tx client.',
        },
      ],
    },
  },
);
