import { test, expect } from 'claude-code/testing'
import { suggestRerun } from '../hooks/rerun.mjs'

test('Maven: reruns only the failing methods, keeping -pl and quiet flags', () => {
  const out = [
    '[ERROR] Tests run: 3, Failures: 1 <<< FAILURE! -- in com.acme.FooTest',
    '[ERROR] com.acme.FooTest.bar -- Time elapsed: 0.01 s <<< FAILURE!',
    '[ERROR] Failures: ',
    '[ERROR]   FooTest.bar:42 expected: <1> but was: <2>',
    '[INFO] BUILD FAILURE',
  ].join('\n')

  expect(suggestRerun('./mvnw -q -pl api verify | tee b.log', out)).toBe(
    './mvnw -q -pl api test -Dtest=FooTest#bar -Dsurefire.failIfNoSpecifiedTests=false',
  )
})

test('Maven: JUnit 4 wording and Failsafe ITs', () => {
  expect(suggestRerun('mvn verify', '[ERROR] bar(com.acme.OrderIT)  Time elapsed: 0.2 s  <<< ERROR!')).toBe(
    'mvn verify -Dit.test=OrderIT#bar -Dfailsafe.failIfNoSpecifiedTests=false',
  )
})

test('Gradle: --tests per failing method, on the task that ran', () => {
  const out = 'com.acme.FooTest > bar() FAILED\n    org.opentest4j.AssertionFailedError\nFooTest > baz FAILED'
  expect(suggestRerun('./gradlew :api:test', out)).toBe('./gradlew :api:test --tests com.acme.FooTest.bar --tests FooTest.baz')
})

test('Jest, Vitest, Angular and npm scripts: the failing spec files', () => {
  expect(suggestRerun('npx jest --ci', 'FAIL src/app/foo.spec.ts\n  ● foo › works')).toBe('npx jest src/app/foo.spec.ts')
  expect(suggestRerun('npx vitest run', ' FAIL  src/a.test.ts > suite > case')).toBe('npx vitest run src/a.test.ts')
  expect(suggestRerun('ng test --watch=false', 'FAIL src/app/x.component.spec.ts')).toBe(
    'npx ng test --watch=false --include=src/app/x.component.spec.ts',
  )
  expect(suggestRerun('npm run test -- --watch=false', 'FAIL  src/a.test.tsx')).toBe('npm test -- src/a.test.tsx')
})

test('pytest: the failing node ids, with the same launcher', () => {
  const out = 'FAILED tests/test_a.py::test_x - AssertionError\nFAILED tests/test_b.py::T::test_y[1-2]'
  expect(suggestRerun('python -m pytest -x', out)).toBe("python -m pytest tests/test_a.py::test_x 'tests/test_b.py::T::test_y[1-2]'")
})

test('nothing to target: no suggestion', () => {
  expect(suggestRerun('mvn test', '[INFO] BUILD FAILURE')).toBe(null)
  expect(suggestRerun('cat log', 'FAIL src/a.spec.ts')).toBe(null)
  expect(suggestRerun(undefined as any, 'x')).toBe(null)
})

test('a cd before the runner is kept, and so is -f', () => {
  const out = '[ERROR]   FooTest.bar:42 expected: <1> but was: <2>'
  expect(suggestRerun('cd backend && ./mvnw test | tee b.log', out)).toBe(
    'cd backend && ./mvnw test -Dtest=FooTest#bar -Dsurefire.failIfNoSpecifiedTests=false',
  )
  expect(suggestRerun('mvn -f backend/pom.xml test', out)).toBe(
    'mvn -f backend/pom.xml test -Dtest=FooTest#bar -Dsurefire.failIfNoSpecifiedTests=false',
  )
  expect(suggestRerun('cd web && npx jest', 'FAIL src/a.spec.ts')).toBe('cd web && npx jest src/a.spec.ts')
  expect(suggestRerun('cd api && pytest -q', 'FAILED tests/test_a.py::test_x - Err')).toBe('cd api && pytest tests/test_a.py::test_x')
})

test('Maven: unit tests and ITs failing together get both properties', () => {
  const out = '[ERROR]   FooIT.bar:42 x\n[ERROR]   AuditTest.baz:1 y'
  expect(suggestRerun('mvn verify', out)).toBe(
    'mvn verify -Dtest=AuditTest#baz -Dsurefire.failIfNoSpecifiedTests=false -Dit.test=FooIT#bar -Dfailsafe.failIfNoSpecifiedTests=false',
  )
})

// The outputs below are cut from real runs: Maven 3.9 / Surefire 3.5, Gradle 8.14, Angular 22.
test('Maven: a failing @BeforeAll reruns the class, and lifecycle methods are not targets', () => {
  const out = [
    '[ERROR] com.acme.BarTest.one -- Time elapsed: 0.028 s <<< ERROR!',
    '[ERROR] com.acme.FooTest -- Time elapsed: 0.004 s <<< ERROR!',
    '[ERROR] Errors: ',
    '[ERROR]   BarTest.init:4 IllegalState x',
    '[ERROR]   FooTest.setup:4 IllegalState db down',
  ].join('\n')

  expect(suggestRerun('mvn test', out)).toBe('mvn test -Dtest=BarTest#one,FooTest -Dsurefire.failIfNoSpecifiedTests=false')
})

test('Maven: settings, profiles, properties and env vars are repeated, the goals are not', () => {
  const out = '[ERROR] com.acme.FooTest.bar(int)[1] -- Time elapsed: 0.01 s <<< FAILURE!'

  expect(suggestRerun('TZ=UTC mvn -s ci.xml -P it -Dspring.profiles.active=test -Dtest=Old --projects=api clean install', out)).toBe(
    'TZ=UTC mvn -s ci.xml -P it -Dspring.profiles.active=test --projects=api test -Dtest=FooTest#bar -Dsurefire.failIfNoSpecifiedTests=false',
  )
})

test('many failures become classes, and too many classes give no suggestion', () => {
  const failed = (cls: number, n: number) => Array.from({ length: cls }, (_, c) => Array.from({ length: n }, (_, i) => `[ERROR]   T${c}Test.m${i}:1 x`)).flat().join('\n')

  expect(suggestRerun('mvn test', failed(2, 4))).toBe('mvn test -Dtest=T0Test,T1Test -Dsurefire.failIfNoSpecifiedTests=false')
  expect(suggestRerun('mvn test', failed(11, 1))).toBe(null)
})

test('Gradle: parameterized, nested and display-name failures are all covered', () => {
  const out = [
    '> Task :api:test',
    'FooTest > says hello world FAILED',
    'BarTest > param(int) > [1] 1 FAILED',
    'BazTest > Inner > deep() FAILED',
    '> Task :api:test FAILED',
  ].join('\n')

  expect(suggestRerun('./gradlew -p backend build', out)).toBe(
    "./gradlew -p backend :api:test --tests FooTest --tests BarTest.param --tests 'BazTest$Inner.deep'",
  )
})

test('ng test with a Vitest project label, directly and through npm', () => {
  const coloured = ' FAIL   ngp  src/app/app.spec.ts > App > should create the app'
  const plain = ' FAIL  |ngp| src/app/app.spec.ts > App > should create the app'

  expect(suggestRerun('ng test ngp', coloured)).toBe('npx ng test ngp --watch=false --include=src/app/app.spec.ts')
  expect(suggestRerun('npm test', `> ng test\n${plain}`)).toBe('npm test -- --watch=false --include=src/app/app.spec.ts')
})

test('the package, the script and the runner config stay in the rerun', () => {
  const out = 'FAIL src/a.spec.ts'

  expect(suggestRerun('npm --prefix web test', out)).toBe('npm --prefix web test -- src/a.spec.ts')
  expect(suggestRerun('pnpm --filter api run test:unit', out)).toBe('pnpm --filter api test:unit src/a.spec.ts')
  expect(suggestRerun('yarn workspace api test', out)).toBe('yarn workspace api test src/a.spec.ts')
  expect(suggestRerun('CI=1 npx jest -c jest.e2e.js --runInBand', out)).toBe('CI=1 npx jest -c jest.e2e.js src/a.spec.ts')
})

test('a run inside a container is rerun inside it', () => {
  const out = '[ERROR]   FooTest.bar:12 expected\n[INFO] BUILD FAILURE'

  expect(suggestRerun('docker compose -f ci.yml run --rm app mvn test', out)).toBe(
    'docker compose -f ci.yml run --rm app mvn test -Dtest=FooTest#bar -Dsurefire.failIfNoSpecifiedTests=false',
  )
  expect(suggestRerun('docker compose run app sh -c "mvn test"', out)).toBeNull()
})

test('PowerShell gets the -D properties quoted', () => {
  const out = '[ERROR]   FooTest.bar:12 expected\n[INFO] BUILD FAILURE'

  expect(suggestRerun('.\\mvnw.cmd test', out, { powershell: true })).toBe(
    ".\\mvnw.cmd test '-Dtest=FooTest#bar' '-Dsurefire.failIfNoSpecifiedTests=false'",
  )
})
