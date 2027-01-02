import type { Config } from 'jest'

const config: Config = {
  testEnvironment: 'node',
  transform: {
    // (+ Jest's globals for the tests: TypeScript ≥ 6 only loads the types listed)
    '^.+\\.ts$': ['ts-jest', { tsconfig: { types: ['node', 'jest'] } }],
    // web-push ≥ 4 and its proxy agent are ES modules only: Node loads them as they are, the tests
    // get them as CommonJS
    '^.+\\.js$': ['ts-jest', { tsconfig: { allowJs: true }, diagnostics: false }],
  },
  transformIgnorePatterns: ['/node_modules/(?!(web-push|https-proxy-agent|agent-base|proxy-agent-negotiate)/)'],
  roots: ['<rootDir>/src', '<rootDir>/tests'],
  testMatch: ['**/*.test.ts', '**/*.spec.ts'],
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/index.ts',
    '!src/db/**',
    '!src/types/**',
  ],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
  },
  globalSetup: '<rootDir>/tests/globalSetup.ts',
  setupFiles: ['<rootDir>/tests/setupEnv.ts'],
  setupFilesAfterEnv: ['<rootDir>/tests/setupDb.ts'],
  forceExit: true,
}

export default config
