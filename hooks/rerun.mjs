import { isTestCommand } from './detect.mjs'

// Builds a narrower command that reruns only the tests a runner reported as
// failed, so the next attempt costs seconds instead of a whole build.
// Pure functions: the module decides when to show the result.

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g
// Wider than the detection tail: every failed test must be seen, and the
// runners print the detail of each one before their summary.
const TAIL_CHARS = 40000
// Beyond MAX_TARGETS tests the rerun names classes (or files) instead, and
// beyond MAX_GROUPS of those the whole suite is the right command: a shorter
// list would silently skip failures.
const MAX_TARGETS = 5
const MAX_GROUPS = 10

const ENV_ASSIGNMENT = /^[A-Za-z_]\w*=/

function unique(list) {
  return [...new Set(list)]
}

// Files or ids, grouped by `groupOf` when there are too many; [] when even the
// groups are too many to name.
function limit(ids, groupOf) {
  const all = unique(ids)
  if (all.length <= MAX_TARGETS) {
    return all
  }
  const groups = groupOf ? unique(all.map(groupOf)) : all

  return groups.length <= MAX_GROUPS ? groups : []
}

// `{ cls, method }` targets as `cls<sep>method`; a class that failed as a whole
// (method null) absorbs its methods.
function testIds(targets, sep) {
  const whole = new Set(targets.filter(t => !t.method).map(t => t.cls))
  const ids = unique(targets.map(t => (t.method && !whole.has(t.cls) ? `${t.cls}${sep}${t.method}` : t.cls)))

  return limit(ids, id => targets.find(t => id === t.cls || id === `${t.cls}${sep}${t.method}`).cls)
}

function quote(arg) {
  return /^[\w./:#@,=+-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`
}

// Words of a command line; a quoted part stays with its word, quotes included.
function words(line) {
  return line.match(/(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s"'])+/g) ?? []
}

function baseName(token) {
  return token
    .split(/[\\/]/)
    .pop()
    .replace(/\.(?:cmd|bat|exe|ps1)$/i, '')
}

// `SPRING_PROFILES_ACTIVE=it ./mvnw test`: the assignments are part of the run.
function envOf(tokens) {
  const at = tokens.findIndex(t => !ENV_ASSIGNMENT.test(t))

  return tokens.slice(0, Math.max(0, at))
}

// The flags worth repeating: `pairs` take the next word as value, `single`
// matches a whole word.
function keptFlags(tokens, pairs, single) {
  const keep = []
  for (let i = 0; i < tokens.length && tokens[i] !== '--'; i += 1) {
    const bare = tokens[i].replace(/^["']/, '')
    if (pairs.has(bare) && tokens[i + 1]) {
      keep.push(tokens[i], tokens[i + 1])
      i += 1
    } else if (single.test(bare)) {
      keep.push(tokens[i])
    }
  }

  return keep
}

// The part of the command line that ran the tests, with the `cd`s before it:
// `cd backend && ./mvnw test | tee log` -> { line: './mvnw test', prefix: 'cd backend && ' }.
// Falls back to the first part when none is recognised as a runner.
function locate(command) {
  const parts = command.split(/\|\||&&|[|;\n]/).map(part => part.trim()).filter(Boolean)
  const at = Math.max(0, parts.findIndex(part => isTestCommand(part)))
  const cds = parts.slice(0, at).filter(part => /^cd\s+\S+$/.test(part))

  return { line: parts[at] ?? '', prefix: cds.map(part => `${part} && `).join('') }
}

// `com.acme.FooTest` -> `FooTest`; Surefire's -Dtest takes the simple name.
function simpleClass(name) {
  return name.split('.').pop()
}

// `com.acme.FooTest.bar` -> the method; `com.acme.FooTest` (a failing
// @BeforeAll, a class that cannot start) -> the whole class.
function surefireName(name) {
  const parts = name.split('.')
  const last = parts.at(-1)
  const isClass = /^[A-Z]/.test(last) && !/^[A-Z]/.test(parts.at(-2) ?? '')

  return isClass ? { cls: last, method: null } : { cls: parts.at(-2) ?? last, method: parts.length > 1 ? last : null }
}

// Surefire / Failsafe, JUnit 4 and 5, Maven 3 and 4 wording.
function mavenTargets(text) {
  const found = []
  for (const m of text.matchAll(/^\[ERROR\]\s+(\S.*?)\s+(?:--\s+)?Time elapsed:.*<<<\s*(?:FAILURE|ERROR)!/gm)) {
    // JUnit 4: bar(com.acme.FooTest), bar[1](com.acme.FooTest)
    const four = m[1].match(/^([\w$]+)(?:\[[^\]]*\])?\(((?:[\w$]+\.)+[\w$]+)\)$/)
    // JUnit 5: com.acme.FooTest.bar, com.acme.FooTest.bar(int)[1]
    const five = m[1].match(/^([\w.$]+)(?:\([^)]*\))?(?:\[\d+\])?$/)
    if (four) {
      found.push({ cls: simpleClass(four[2]), method: four[1] })
    } else if (five) {
      found.push(surefireName(five[1]))
    }
  }

  // [ERROR]   FooTest.bar:42 expected: <1> but was: <2>
  // The summary also names lifecycle methods (`FooTest.setUp:4`), which select
  // no test: it only counts for classes the detail lines did not report.
  const detailed = new Set(found.map(t => t.cls))
  for (const m of text.matchAll(/^\[ERROR\]\s{2,}([\w.$]+)\.([\w$]+):\d+/gm)) {
    if (!detailed.has(simpleClass(m[1]))) {
      found.push({ cls: simpleClass(m[1]), method: m[2] })
    }
  }

  return testIds(found, '#')
}

const MAVEN_PAIRS = new Set([
  '-pl', '--projects', '-f', '--file', '-s', '--settings', '-gs', '--global-settings', '-t', '--toolchains',
  '-P', '--activate-profiles', '-D', '--define',
])
// Every property but the ones that choose or skip tests, which the rerun sets itself.
const MAVEN_SINGLE =
  /^(?:-q|-B|-o|-U|-am|--quiet|--batch-mode|--offline|--update-snapshots|--also-make)$|^-P.+|^--(?:projects|file|settings|activate-profiles)=|^-D(?!(?:test|it\.test|skipTests|skipITs|maven\.test\.skip|surefire\.failIfNoSpecifiedTests|failsafe\.failIfNoSpecifiedTests)(?:[="']|$)).+/

function mavenRerun(line, text) {
  const targets = mavenTargets(text)
  if (targets.length === 0) {
    return null
  }

  const tokens = words(line)
  const runner = tokens.find(t => /(?:^|[\\/])mvn(?:w|d)?(?:\.cmd)?$/.test(t))
  if (!runner) {
    return null
  }

  // Keep what selects the modules and configures the build; drop the goals.
  const keep = keptFlags(tokens, MAVEN_PAIRS, MAVEN_SINGLE)
  // Failsafe ITs run under verify with -Dit.test, Surefire's tests with -Dtest;
  // both kinds failing at once need verify and both properties.
  const isIt = id => /(?:IT|ITCase)(?:[#$]|$)/.test(id)
  const units = targets.filter(t => !isIt(t))
  const its = targets.filter(isIt)
  const args = []
  if (units.length > 0) {
    args.push(`-Dtest=${quote(units.join(','))}`, '-Dsurefire.failIfNoSpecifiedTests=false')
  }
  if (its.length > 0) {
    args.push(`-Dit.test=${quote(its.join(','))}`, '-Dfailsafe.failIfNoSpecifiedTests=false')
  }

  return [...envOf(tokens), runner, ...keep, its.length > 0 ? 'verify' : 'test', ...args].join(' ')
}

// One line of Gradle's test log without the trailing FAILED, e.g.
// `FooTest > Inner > bar(int) > [1] 1`. Null when the class cannot be named.
function gradleTarget(line) {
  const [first, ...rest] = line.split(' > ')
  if (rest.length === 0 || !/^[\w.$]+$/.test(first)) {
    return null
  }

  let cls = first
  for (const [i, part] of rest.entries()) {
    const call = part.match(/^([A-Za-z_$][\w$]*)\(.*\)$/)
    if (call) {
      return { cls, method: call[1] }
    }
    // A display name (or a failure of the class itself): run the whole class.
    if (!/^[A-Za-z_$][\w$]*$/.test(part) || part === 'classMethod' || part === 'initializationError') {
      break
    }
    if (i === rest.length - 1) {
      return { cls, method: part }
    }
    cls += `$${part}`
  }

  return { cls, method: null }
}

function gradleRerun(line, text) {
  const failed = [...text.matchAll(/^(?!> )(\S.* > .+?) FAILED\s*$/gm)].map(m => gradleTarget(m[1]))
  // A failure that cannot be named would be silently left out of the rerun.
  if (failed.length === 0 || failed.includes(null)) {
    return null
  }
  const targets = testIds(failed, '.')
  if (targets.length === 0) {
    return null
  }

  const tokens = words(line)
  const runner = tokens.find(t => /(?:^|[\\/])gradlew?(?:\.bat)?$/.test(t))
  if (!runner) {
    return null
  }
  // The test task the command names (`:api:test`); for a bare `test` or `build`,
  // the module task Gradle reports as failed.
  const named = tokens.find(t => /^[\w.:-]*(?:^|:|[a-z])(?:test|Test)$/.test(t))
  const reported = text.match(/^> Task (:[\w.:-]*[tT]est) FAILED/m)?.[1]
  const task = !named?.includes(':') && reported && reported !== ':test' ? reported : (named ?? 'test')
  const keep = keptFlags(tokens, new Set(['-p', '--project-dir']), /^-[PD].+|^--(?:offline|quiet|project-dir=.*)$|^-q$/)

  return [...envOf(tokens), runner, ...keep, task, ...targets.flatMap(t => ['--tests', quote(t)])].join(' ')
}

// jest / vitest: "FAIL src/app/foo.spec.ts", possibly with a project label
// ("FAIL |web| src/…", "FAIL  web  src/…", as `ng test` prints it).
const FAILED_FILE = /^\s*FAIL\s+(?:\|[^|\n]+\|\s+|(?!\S+\.(?:spec|test)\.)\S+\s+)?(\S+\.(?:spec|test)\.[cm]?[jt]sx?)\b/gm
const PKG_PAIRS = new Set(['--prefix', '--cwd', '--filter', '-F', '-C', '--dir', '-w', '--workspace'])
const PKG_SINGLE = /^--(?:prefix|cwd|filter|dir|workspace)=|^(?:-r|--recursive|--workspaces)$/

// `npm --prefix web run test:unit` -> the same package and script, with `args`.
function scriptRerun(tokens, at, args) {
  const pm = baseName(tokens[at])
  const rest = tokens.slice(at + 1)
  const keep = keptFlags(rest, PKG_PAIRS, PKG_SINGLE)
  if (pm === 'yarn' && rest[0] === 'workspace' && rest[1]) {
    keep.unshift('workspace', rest[1])
  }
  const name = rest.find(t => /^(?:test|t)(?::|$)/.test(t)) ?? 'test'
  const script = name === 'test' || name === 't' ? ['test'] : pm === 'npm' || pm === 'bun' ? ['run', name] : [name]

  return [...envOf(tokens), pm, ...keep, ...script, ...(pm === 'npm' ? ['--'] : []), ...args]
}

function jsRerun(line, text) {
  const files = limit([...text.matchAll(FAILED_FILE)].map(m => m[1]))
  if (files.length === 0) {
    return null
  }

  const tokens = words(line)
  const runnerAt = tokens.findIndex(t => /^(?:jest|vitest)$/.test(baseName(t)))
  if (runnerAt >= 0) {
    const name = baseName(tokens[runnerAt])
    const before = tokens.slice(0, runnerAt)
    const bare = before.every(t => ENV_ASSIGNMENT.test(t)) && !/[\\/]/.test(tokens[runnerAt])
    const keep = keptFlags(
      tokens.slice(runnerAt + 1),
      new Set(['-c', '--config', '--project', '--root', '--selectProjects']),
      /^--(?:config|project|root)=/,
    )

    return [...before, ...(bare ? ['npx'] : []), tokens[runnerAt], ...(name === 'vitest' ? ['run'] : []), ...keep, ...files.map(quote)].join(' ')
  }

  const include = files.map(f => `--include=${quote(f)}`)
  const ngAt = tokens.findIndex(t => baseName(t) === 'ng')
  if (ngAt >= 0 && /^(?:test|t)$/.test(tokens[ngAt + 1] ?? '')) {
    const next = tokens[ngAt + 2]
    const project = next && !next.startsWith('-') ? [next] : []
    const keep = keptFlags(tokens.slice(ngAt + 2), new Set(['-c', '--configuration']), /^--configuration=/)

    return [...envOf(tokens), 'npx', 'ng', 'test', ...project, ...keep, '--watch=false', ...include].join(' ')
  }

  const at = tokens.findIndex(t => /^(?:npm|pnpm|yarn|bun)$/.test(baseName(t)))
  if (at < 0) {
    return null
  }
  // `npm test` of an Angular project runs `ng test`, which refuses file names.
  const isAngular = /^> .*\bng (?:test|t)\b|Application bundle generation (?:complete|failed)/m.test(text)

  return scriptRerun(tokens, at, isAngular ? ['--watch=false', ...include] : files.map(quote)).join(' ')
}

function pytestRerun(line, text) {
  // FAILED tests/test_a.py::test_x - AssertionError
  const ids = limit(
    [...text.matchAll(/^FAILED\s+(\S+\.py::\S+)/gm)].map(m => m[1]),
    id => id.split('::')[0],
  )
  if (ids.length === 0) {
    return null
  }

  const prefix = line.match(/^(.*?\bpytest\b)/)?.[1] ?? 'pytest'

  return `${prefix} ${ids.map(quote).join(' ')}`
}

// `docker compose run app mvn test` runs in the container: that part is kept as
// it is, and only what follows is narrowed.
const CONTAINER = /^(?:docker|docker-compose|podman|kubectl|ssh)$/
const INNER_RUNNER = /^(?:mvnw?|mvnd|gradlew?|jest|vitest|ng|npm|npx|pnpm|yarn|bun|pytest|python3?)$/

function splitContainer(line) {
  const tokens = words(line)
  const first = tokens.find(t => !ENV_ASSIGNMENT.test(t))
  if (!first || !CONTAINER.test(baseName(first))) {
    return { wrapper: '', line }
  }
  const at = tokens.findIndex((t, i) => i > 0 && INNER_RUNNER.test(baseName(t)))

  // No runner to be seen (a quoted `sh -c`): nothing can be narrowed safely.
  return at < 0 ? { wrapper: '', line: '' } : { wrapper: `${tokens.slice(0, at).join(' ')} `, line: tokens.slice(at).join(' ') }
}

// PowerShell splits a bare `-Dsurefire.x=false` at the dot.
function forPowerShell(rerun) {
  return words(rerun)
    .map(w => (w.startsWith('-D') ? `'${w.replace(/'/g, '')}'` : w))
    .join(' ')
}

// Returns a narrower command, or null when the output names no failed test
// this knows how to target.
export function suggestRerun(command, text, { powershell = false } = {}) {
  if (typeof command !== 'string' || typeof text !== 'string' || !text) {
    return null
  }

  const tail = text.slice(-TAIL_CHARS).replace(ANSI, '')
  const { line: found, prefix } = locate(command)
  const { wrapper, line } = splitContainer(found)

  let rerun
  if (/(?:^|[\s\\/])mvn(?:w|d)?(?:\.cmd)?\b/.test(line)) {
    rerun = mavenRerun(line, tail)
  } else if (/(?:^|[\s\\/])gradlew?(?:\.bat)?\b/.test(line)) {
    rerun = gradleRerun(line, tail)
  } else if (/\bpytest\b/.test(line)) {
    rerun = pytestRerun(line, tail)
  } else {
    rerun = jsRerun(line, tail)
  }

  return rerun ? `${prefix}${wrapper}${powershell ? forPowerShell(rerun) : rerun}` : null
}
