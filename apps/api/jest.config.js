// Unit tests: src/**/*.spec.ts, no DB or Redis.
module.exports = {
  rootDir: 'src',
  testRegex: '\.spec\.ts$',
  transform: { '^.+\.ts$': ['ts-jest', { tsconfig: '<rootDir>/../tsconfig.json' }] },
  testEnvironment: 'node',
};
