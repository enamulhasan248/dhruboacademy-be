// API tests: Supertest on the real app, compose MySQL (edtech_api_test) + Redis db 15 (D-036).
module.exports = {
  rootDir: '..',
  testRegex: 'test/.*\.api\.ts$',
  transform: { '^.+\.ts$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.json' }] },
  testEnvironment: 'node',
  globalSetup: '<rootDir>/test/global-setup.ts',
  setupFiles: ['<rootDir>/test/env.ts'],
  testTimeout: 30000,
};
