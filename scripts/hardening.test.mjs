// The mechanics that replaced prose rules: hand-back mode and scripts pin at init, target drift, orphaned tickets, the
// review→fix budget, open decisions, contract drafting and probing, the merger, the verdict writer, sole-writer files,
// registered run logs, and gc of stale runs. Each test builds real git state in temp dirs; nothing touches ~/.local/state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  init, next, tick, pin, take, frontier, prepareTicket, brief, mergeTicket, verdict, setRegistry, checkRun, checkContract,
  checkReceipt, commit, configure, prepare, worktreeGet, runLogged, scriptsPin, ownerDecisions, gc, MAX_BRIEF_BYTES,
  adopt, controlDir, firstStageArgv, gcAll, stateDir, setStatus, amendClaims, discoverCheck, land, preflight,
  ensureControl, cleanup, worktreeReturn, grant, flightRows, markedLive, parseTodo, dismissedBugs, unresolvedBugs,
  probe, sinceDispatch, handback, handbackText, handbackFresh, event, ROOT,
} from './goal.mjs';

const GOAL = path.join(import.meta.dirname, 'goal.mjs');

process.env.TO_AUTO_TREEHOUSE = ''; // plain git worktrees: a treehouse on PATH must not lease real pool slots
const WHO = { agent: 'test-session', harness: 'test' };
// The owner's words are read from here (ownerWords); never the real sessions folder.
process.env.TO_AUTO_SESSIONS = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-words-'));
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
const tmp = (prefix) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/** A repo with a.txt on main and a prepared control plane (workspace.json recorded), as stage 00 leaves it. */
function setup() {
  const repo = tmp('hard-repo-');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 't@t');
  git(repo, 'config', 'user.name', 't');
  write(path.join(repo, 'a.txt'), 'a\nb\nc\nd\ne\nhello\n');
  write(path.join(repo, 'b.txt'), 'b\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'init');
  configure();
  process.env.TO_AUTO_HOME = tmp('hard-state-');
  const { workspace } = prepare(repo);
  const control = process.env.TO_AUTO_HOME;
  const read = (rel) => fs.readFileSync(path.join(control, rel), 'utf8');
  return { repo, control, workspace, read };
}

/** Fixture state committed past every guard, as an older goal.mjs or another tool left it. */
function rawCommit(control, message = 'fixture') {
  git(control, 'add', '-A');
  execFileSync('git', ['-C', control, 'commit', '-qm', message], { env: { ...process.env, TO_AUTO_WRITER: '1' } });
}

/** What the owner typed in the run's session, as the prompt hook keeps it; no arguments = a harness that keeps nothing. */
function ownerSays(...texts) {
  const file = path.join(process.env.TO_AUTO_SESSIONS, `${WHO.agent}.owner.jsonl`);
  if (!texts.length) return fs.rmSync(file, { force: true });
  return fs.writeFileSync(file, texts.map((text) => `${JSON.stringify({ at: '2026-01-01T00:00:00.000Z', text })}\n`).join(''));
}

const registry = (control) => JSON.parse(fs.readFileSync(path.join(control, 'runs.json'), 'utf8'));
function editRegistry(control, fn) {
  const runs = registry(control);
  fn(runs[0]);
  write(path.join(control, 'runs.json'), `${JSON.stringify(runs, null, 2)}\n`);
  rawCommit(control, '[x] fixture: registry');
}
const codes = (control, opts) => checkRun(control, 'x', opts).problems.map((p) => p.code);
const ticketText = (status, claims, extra = '') => `# t\n\n**Status:** ${status}\n**Blocked by:** None\n**Claims:** ${claims}\n${extra}`;
function seedTicket(repo, control, file, text) {
  write(path.join(control, 'tracker/x/issues', file), text);
  commit(repo, `[x] seed ${file}`, [`tracker/x/issues/${file}`]);
}
function setReviewBase(repo, control, sha) {
  const ledger = path.join(control, 'runs/x/ledger.md');
  fs.writeFileSync(ledger, fs.readFileSync(ledger, 'utf8').replace('## NOW\n', `## NOW\n- review_base: ${sha}\n`));
  commit(repo, '[x] review_base', ['runs/x/ledger.md']);
}

test('a run registered before pins, modes and the verdict writer still checks, resumes and gc-s cleanly', () => {
  const { repo, control } = setup();
  init(repo, 'x', 'X', WHO);
  editRegistry(control, (e) => { delete e.mode; delete e.target; delete e.scripts; });
  assert.deepEqual(codes(control), []);
  const at = next(control, 'x');
  assert.equal(at.mode, 'branch', 'no supervisor.json target: the documented default');
  assert.equal(at.warnings, undefined);
  assert.doesNotThrow(() => gc(repo));
});

test('init records the hand-back mode, the target branch and the scripts pin, and next reports them', () => {
  const { repo, control } = setup();
  init(repo, 'x', 'X', WHO);
  const [entry] = registry(control);
  assert.deepEqual([entry.mode, entry.target], ['branch', 'main']);
  assert.deepEqual(entry.scripts, scriptsPin());
  assert.deepEqual([next(control, 'x').mode, next(control, 'x').target], ['branch', 'main']);
  assert.throws(() => init(repo, 'y', 'Y', { ...WHO, mode: 'supervisor' }), /needs --target-branch/);
  assert.throws(() => init(repo, 'z', 'Z', { ...WHO, mode: 'nope' }), /--mode is one of branch, supervisor, pr/);
  init(repo, 'p', 'P', { ...WHO, mode: 'pr' });
  assert.equal(next(control, 'p').mode, 'pr');
});

test('SCRIPTS_MOVED: scripts that changed under a run are flagged by check and next until pin accepts them', () => {
  const { repo, control, read } = setup();
  init(repo, 'x', 'X', WHO);
  editRegistry(control, (e) => { e.scripts = { sha256: '0'.repeat(64), commit: 'a'.repeat(40) }; });
  assert.deepEqual(codes(control), ['SCRIPTS_MOVED']);
  assert.match(next(control, 'x').warnings[0].message, /changed under this run.*goal\.mjs pin x/);
  assert.match(pin(repo, 'x'), /now runs scripts/);
  assert.deepEqual(codes(control), []);
  assert.deepEqual(registry(control)[0].scripts, scriptsPin());
  assert.match(read('runs/x/ledger.md'), /\[pin\] scripts aaaaaaaaaaaa → /);
  assert.match(pin(repo, 'x'), /already runs the current scripts/);
});

test('TARGET_DIVERGED: the target moving under files the run changed or claims is flagged, take refuses, merging it in clears it', () => {
  const { repo, control } = setup();
  init(repo, 'x', 'X', WHO);
  const wt = worktreeGet(repo, 'x');
  write(path.join(wt, 'a.txt'), 'A\nb\nc\nd\ne\nhello\n');
  git(wt, 'commit', '-qam', 'run changes a');
  write(path.join(repo, 'c.txt'), 'c\n');
  git(repo, 'add', 'c.txt');
  git(repo, 'commit', '-qm', 'main adds an unrelated file');
  assert.deepEqual(codes(control), [], 'a target change the run does not touch is not drift');
  write(path.join(repo, 'a.txt'), 'a\nb\nc\nd\nE\nhello\n');
  git(repo, 'commit', '-qam', 'main redesigns a');
  const problem = checkRun(control, 'x').problems.find((p) => p.code === 'TARGET_DIVERGED');
  assert.match(problem.message, /main took 2 commit\(s\) since goal\/x left it .* changing 1 file\(s\) this run changed or claims \(a\.txt\)/);
  seedTicket(repo, control, '01-b.md', ticketText('ready-for-agent', 'exclusive: b.txt'));
  assert.throws(() => take(repo, 'x', 1), /main took 2 commit\(s\)/);
  assert.throws(() => setStatus(repo, 'x', '01', 'in-flight'), /main took 2 commit\(s\)/, 'taking one chosen ticket meets the same refusal');
  git(wt, 'merge', '-q', '--no-edit', 'main');
  assert.deepEqual(codes(control), []);
  write(path.join(repo, 'b.txt'), 'B\n');
  git(repo, 'commit', '-qam', 'main changes a file an open ticket claims');
  assert.match(checkRun(control, 'x').problems.find((p) => p.code === 'TARGET_DIVERGED').message, /\(b\.txt\)/);
  git(wt, 'merge', '-q', '--no-edit', 'main');
  assert.deepEqual(take(repo, 'x', 1), ['01']);
});

test('TICKET_IDLE: an in-flight ticket nothing has touched is flagged without waiting for STALE; a worker sign clears it', () => {
  const { repo, control } = setup();
  init(repo, 'x', 'X', WHO);
  seedTicket(repo, control, '01-a.md', ticketText('ready-for-agent', 'exclusive: a.txt'));
  take(repo, 'x', 1);
  assert.deepEqual(codes(control), []);
  const later = Date.now() + 45 * 60 * 1000;
  assert.deepEqual(codes(control, { now: later, staleHours: 24 }), ['TICKET_IDLE']);
  assert.match(checkRun(control, 'x', { now: later, staleHours: 24 }).problems[0].message, /ticket 01 is in flight but nothing shows a worker on it for 45m/);
  const flight = path.join(control, 'runs/x/tickets/01.status.md');
  write(flight, 'heartbeat: now\nslice: 1/3\n');
  const beat = (later - 60 * 1000) / 1000;
  fs.utimesSync(flight, beat, beat);
  assert.deepEqual(codes(control, { now: later, staleHours: 24 }), [], 'a heartbeat a minute old is a live worker');
  write(flight, '**Status:** in-flight\nheartbeat: now\n');
  assert.deepEqual(codes(control), ['STATUS_COPY'], 'the flight record never carries a second ticket state');
});

test('the review→fix budget: a run makes at most one fix ticket per planned ticket, and take refuses the rest', () => {
  const { repo, control } = setup();
  init(repo, 'x', 'X', WHO);
  // Landed tickets, as goal.mjs status would have left them: a new ticket file enters only as ready or blocked.
  write(path.join(control, 'tracker/x/issues/01-a.md'), ticketText('done', 'exclusive: a.txt'));
  write(path.join(control, 'tracker/x/issues/02-f.md'), ticketText('done', 'exclusive: a.txt', '**From review:** 01\n'));
  write(path.join(control, 'tracker/x/issues/03-f.md'), ticketText('done', 'exclusive: a.txt', '**From review:** 01\n'));
  rawCommit(control, '[x] fixture: three tickets landed');
  assert.deepEqual(frontier(control, 'x').malformed, [], 'the floor is two fix tickets');
  seedTicket(repo, control, '04-f.md', ticketText('ready-for-agent', 'exclusive: b.txt', '**From review:** 03\n'));
  const [bad] = frontier(control, 'x').malformed;
  assert.equal(bad.id, '04');
  assert.match(bad.problems[0], /past the run's review→fix budget of 2 .* fix budget spent/);
  assert.throws(() => take(repo, 'x', 1), /fails the claims gate/);
});

test('an open decision in log.md blocks every tick until it is answered; owner answers are collected', () => {
  const { repo, control } = setup();
  init(repo, 'x', 'X', WHO);
  const log = path.join(control, 'runs/x/log.md');
  fs.appendFileSync(log, '- D1 (open) [grill] Q: hold background sends too?\n');
  commit(repo, '[x] D1 asked', ['runs/x/log.md']);
  assert.throws(() => tick(repo, 'x', '00'), /open decision\(s\) D1 \[grill\] Q: hold background sends too\?/);
  // An answer tagged owner stands only on words the owner wrote: the orchestrator's summary of them is not their decision.
  ownerSays('/to-auto X', 'yes, as drafts');
  const summarized = '- D1 [grill] Q: hold background sends too? → A: yes, as drafts (source: owner 2026-11-02)';
  fs.writeFileSync(log, fs.readFileSync(log, 'utf8').replace(/^- D1 \(open\).*$/m, summarized));
  commit(repo, '[x] D1 answered', ['runs/x/log.md']);
  assert.throws(() => tick(repo, 'x', '00'), /tags D1 `\(source: owner\)` but the line quotes nothing the owner wrote/);
  const answered = '- D1 [grill] Q: hold background sends too? → A: "yes, as drafts" (source: owner 2026-11-02)';
  fs.writeFileSync(log, fs.readFileSync(log, 'utf8').replace(summarized, answered));
  commit(repo, '[x] D1 quoted', ['runs/x/log.md']);
  assert.equal(tick(repo, 'x', '00').ticked, '00');
  ownerSays();
  assert.deepEqual(ownerDecisions(fs.readFileSync(log, 'utf8')), [answered]);
});

/** A run worktree plus ticket 01 (claims a.txt) and 02 (claims b.txt) in flight, with contracts drafted. */
function dispatched({ one, two, claims = 'exclusive: a.txt', objective = 'X', before = () => {} }) {
  const ctx = setup();
  const { repo, control } = ctx;
  init(repo, 'x', objective, WHO);
  before(repo, control);
  fs.appendFileSync(path.join(control, 'runs/x/log.md'), '- D1 [grill] Q: q? → A: a (source: owner)\n');
  commit(repo, '[x] D1', ['runs/x/log.md']);
  const run = worktreeGet(repo, 'x');
  seedTicket(repo, control, '01-a.md', ticketText('ready-for-agent', claims, `\n${one}`));
  seedTicket(repo, control, '02-b.md', ticketText('ready-for-agent', 'exclusive: b.txt', `\n${two}`));
  assert.deepEqual(take(repo, 'x', 2), ['01', '02']);
  const drafted = prepareTicket(repo, 'x', '01');
  prepareTicket(repo, 'x', '02');
  return { ...ctx, run, drafted };
}
const fillIn = (repo, control, id) => {
  const rel = `runs/x/tickets/${id}.goal.md`;
  write(path.join(control, rel), fs.readFileSync(path.join(control, rel), 'utf8').replace(/<fill: [^>]*>/g, 'none'));
  commit(repo, `[x] ticket ${id} contract`, [rel]);
  return fs.readFileSync(path.join(control, rel), 'utf8');
};

test('prepare-ticket drafts every file-decided field verbatim, contract refuses <fill:> and probes grep criteria at the base', () => {
  const { repo, control, drafted } = dispatched({
    one: '- [ ] `grep -n hello a.txt` still matches (Invariant: present at base)\n- [ ] a.txt says bye (Red at base: it says hello)\n',
    two: '- [ ] `grep -n nosuchline b.txt` shows the new line\n- [ ] `grep -n x missing.txt` stays empty\n',
  });
  assert.equal(drafted.drafted, true);
  const text = fs.readFileSync(drafted.contract, 'utf8');
  const wt = drafted.worktree;
  assert.match(text, new RegExp(`^- Ticket base: ${git(wt, 'rev-parse', 'HEAD')}$`, 'm'));
  assert.match(text, /^- Worktree \/ branch: .* on goal\/x-t01$/m);
  assert.match(text, /^- Claims: exclusive: a\.txt; a needed path outside them/m);
  const statusFile = path.join(control, 'runs/x/tickets/01.status.md');
  assert.ok(text.includes(`- State folder: ${control} (every runs/… path here is under it, not in your worktree)`), 'the implementer is told where runs/ is');
  assert.ok(text.includes(`node ${GOAL} commit -m "[x] t01 status" ${statusFile}`), 'and the exact command that commits its heartbeat');
  assert.match(text, /^- \[ \] `grep -n hello a\.txt` still matches \(Invariant: present at base\)$/m, 'criteria byte for byte, backticks and all');
  assert.match(text, /^ {2}- D1 \[grill\] Q: q\? → A: a \(source: owner\)$/m, 'owner decisions ride in every contract');
  assert.equal(prepareTicket(repo, 'x', '01').drafted, false, 'a re-dispatch keeps the contract');
  const ticket = (id) => fs.readFileSync(path.join(control, `tracker/x/issues/${id}`), 'utf8');
  assert.match(checkContract({ text, ticketText: ticket('01-a.md'), worktree: wt }).problems.join('\n'), /still has <fill: …> fields/);
  const ok = checkContract({ text: fillIn(repo, control, '01'), ticketText: ticket('01-a.md'), worktree: wt });
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.probes.map((p) => [p.exit, p.lines]), [[0, 1]]);
  const bad = checkContract({ text: fillIn(repo, control, '02'), ticketText: ticket('02-b.md'), worktree: worktreeGet(repo, 'x', '02') }).problems.join('\n');
  assert.match(bad, /`grep -n nosuchline b\.txt` matches nothing at the base/);
  assert.match(bad, /`grep -n x missing\.txt` fails at the ticket base \(exit 2/);
});

test('brief assembles the committed contract and the docs, refusing a contract that does not pass', () => {
  const { repo, control } = dispatched({ one: '- [ ] a.txt says bye (Red at base)\n', two: '- [ ] b.txt says B (Red at base)\n' });
  assert.throws(() => brief(repo, 'x', '01'), /<fill: …> fields/);
  const contract = fillIn(repo, control, '01');
  const out = brief(repo, 'x', '01');
  const text = fs.readFileSync(out.brief, 'utf8');
  assert.ok(out.bytes < MAX_BRIEF_BYTES, `${out.bytes} bytes`);
  assert.ok(text.startsWith(contract.trim()));
  for (const heading of ['# The implement skill', '## The implementer brief', '## The receipt', '## Subagent contract']) assert.ok(text.includes(heading), heading);
  // A worker cannot run a placeholder: two workers read goal.mjs's source to learn how `run` is typed.
  const rules = text.slice(contract.trim().length);
  assert.doesNotMatch(rules, /ROOT\//, 'no pasted rule names the scripts by a placeholder');
  assert.ok(rules.includes(`node ${path.join(ROOT, 'scripts', 'goal.mjs')} run -- <command>`), 'one worked run example');
  assert.match(rules, /Its first and last line is `log: "<path>"`/);
  assert.match(rules, /Never `git checkout` or `git switch` in a checkout that is not your worktree/);
});

test('merge lands a ticket: receipt and claims checked, suite run on the result, a red suite lands nothing', () => {
  const { repo, control, run } = dispatched({ one: '- [ ] a.txt says bye (Red at base)\n', two: '- [ ] b.txt says B (Red at base)\n' });
  fillIn(repo, control, '01');
  const wt = worktreeGet(repo, 'x', '01');
  const base = git(wt, 'rev-parse', 'HEAD');
  write(path.join(wt, 'a.txt'), 'bye\n');
  git(wt, 'commit', '-qam', 'Refs 01');
  const head = git(wt, 'rev-parse', 'HEAD');
  const { log } = runLogged(wt, 'grep -c bye a.txt');
  const receiptRel = 'runs/x/tickets/01.receipt.md';
  write(path.join(control, receiptRel), JSON.stringify({
    ticket: '01', conclusion: 'completed', ticket_base: base, head, changed_files: ['a.txt'],
    criteria: [{ criterion: 'a.txt says bye (Red at base)', result: 'pass', evidence: 'grep -c bye a.txt exit 0' }],
    validation: [{ command: 'grep -c bye a.txt', exit: 0, summary: '1', log }],
    review: { cited_fixed: 0, leads: [] }, not_validated: [], blockers: [], external_effects: [], worktree_clean: true,
  }));
  assert.throws(() => mergeTicket(repo, 'x', '01', { check: 'true' }), /receipt is not committed/);
  commit(repo, '[x] 01 receipt', [receiptRel]);
  const before = git(run, 'rev-parse', 'HEAD');
  assert.throws(() => mergeTicket(repo, 'x', '01', { check: 'false' }), /suite failed on the merged run branch .* stays in flight/);
  assert.equal(git(run, 'rev-parse', 'HEAD'), before, 'a red suite resets the run branch');
  assert.match(fs.readFileSync(brief(repo, 'x', '01').brief, 'utf8'), /a\.txt says bye/, 'a ticket merge sent back is dispatched again, passing receipt or not (BUILD.md § Stuck detection)');
  // A suite wrapped in a lock a worker holds never ran: that is a wait, not a red suite and no stuck signal.
  assert.throws(() => mergeTicket(repo, 'x', '01', { check: 'echo "error: lock integration still held after 120s (/l)" >&2; exit 3' }), /the suite never ran: lock integration still held after 120s.*no stuck signal.*merge again/);
  assert.equal(git(run, 'rev-parse', 'HEAD'), before);
  // A run names its own locks for its suites (`with-lock integration -- make test-integration`): a landing must not queue behind one.
  const locks = path.join(control, 'locks');
  const landed = mergeTicket(repo, 'x', '01', { check: `test -d ${locks}/merge && test ! -e ${locks}/integration` });
  assert.equal(landed.landed, `${before}..${head}`);
  assert.equal(git(run, 'rev-parse', 'HEAD'), head);
  assert.match(fs.readFileSync(path.join(control, 'tracker/x/issues/01-a.md'), 'utf8'), /^\*\*Status:\*\* done$/m);
  assert.match(landed.worktree, /^returned /);
  assert.equal(git(repo, 'branch', '--list', 'goal/x-t01'), '', 'the ticket branch is deleted');
  assert.match(fs.readFileSync(path.join(control, 'runs/x/ledger.md'), 'utf8'), /\[merge\] t01 landed/);
});

/** A run in reviewing on goal/x, with review_base the branch's fork point. */
function reviewing() {
  const ctx = setup();
  const { repo, control } = ctx;
  init(repo, 'x', 'X', WHO);
  const run = worktreeGet(repo, 'x');
  setReviewBase(repo, control, git(run, 'rev-parse', 'HEAD'));
  editRegistry(control, (e) => { e.status = 'reviewing'; });
  const review = (name, body) => {
    write(path.join(control, `runs/x/${name}`), `report\n\n\`\`\`json\n${JSON.stringify(body)}\n\`\`\`\n`);
    commit(repo, `[x] ${name}`, [`runs/x/${name}`]);
  };
  return { ...ctx, run, review };
}

test('verdict: written only from a committed ship review of the branch tip, within the round budget; a typed verdict never marks a run done', () => {
  const { repo, control, run, review } = reviewing();
  const tip = git(run, 'rev-parse', 'HEAD');
  review('review.md', { verdict: 'no-ship', head: tip, open: ['F1 unchecked input'] });
  assert.throws(() => verdict(repo, 'x'), /says no-ship with 1 finding\(s\) open \(F1 unchecked input\)/);
  review('verify.md', { verdict: 'ship', head: 'f'.repeat(40), open: [] });
  assert.throws(() => verdict(repo, 'x'), /verify\.md read f{40}, but goal\/x is at/);
  review('verify.md', { verdict: 'ship', head: tip, open: [] });
  const v = verdict(repo, 'x');
  assert.deepEqual([v.target, v.review_head, v.written_by], ['goal/x', tip, 'goal.mjs verdict']);
  review('verify.md', { verdict: 'ship', head: tip, open: [], again: true });
  assert.throws(() => verdict(repo, 'x'), /verify\.md was rewritten 3 times; stage 8 is one review and one re-verification/);
  // A verdict typed past the guards (TO_AUTO_WRITER skips the hook) still never stands.
  write(path.join(control, 'runs/x/final-verdict.json'), JSON.stringify({ verdict: 'ship', target: 'goal/x', review_head: tip, review_base: tip }));
  rawCommit(control, '[x] typed verdict');
  assert.throws(() => setRegistry(repo, 'x', 'done'), /was not written by `goal\.mjs verdict x`/);
});

test('sole writers: runs.json and final-verdict.json refuse any other commit, whatever path spelling names them', () => {
  const { repo, control } = setup();
  init(repo, 'x', 'X', WHO);
  const headBefore = git(control, 'rev-parse', 'HEAD');
  const cwd = process.cwd();
  try {
    process.chdir(repo); // `./runs.json` from outside the control plane is the spelling the old path check let through
    for (const edit of [(e) => { e.status = 'done'; }, (e) => { e.agent = 'someone-else'; }]) {
      const runs = registry(control);
      edit(runs[0]);
      write(path.join(control, 'runs.json'), JSON.stringify(runs));
      assert.throws(() => commit(repo, '[x] hand', ['./runs.json']), /runs\.json is written only by goal\.mjs init, tick/);
      git(control, 'checkout', '--', 'runs.json');
    }
    const todo = path.join(control, 'runs/x/todo.md');
    fs.writeFileSync(todo, fs.readFileSync(todo, 'utf8').replace('- [ ] 00', '- [x] 00'));
    assert.throws(() => commit(repo, '[x] hand tick', [':(glob)runs/*/todo.md']), /stage 00 is ticked only by/);
  } finally {
    process.chdir(cwd);
  }
  assert.equal(git(control, 'rev-parse', 'HEAD'), headBefore);
  assert.equal(git(control, 'diff', '--cached', '--name-only'), '', 'a refused commit leaves nothing staged');
});

test('a validation log counts only if goal.mjs run recorded it: a hand-made log with a valid footer is refused', () => {
  const { repo } = setup();
  const base = git(repo, 'rev-parse', 'HEAD');
  write(path.join(repo, 'a.txt'), 'bye\n');
  git(repo, 'commit', '-qam', 'Refs 01');
  const head = git(repo, 'rev-parse', 'HEAD');
  const { log } = runLogged(repo, 'echo ok');
  const forged = path.join(path.dirname(log.path), 'forged.log');
  fs.copyFileSync(log.path, forged);
  const receipt = (cited) => JSON.stringify({
    ticket: '01', conclusion: 'completed', ticket_base: base, head, changed_files: ['a.txt'],
    criteria: [{ criterion: 'works', result: 'pass', evidence: 'echo ok' }],
    validation: [{ command: 'echo ok', exit: 0, summary: 'ok', log: cited }],
    review: { cited_fixed: 0, leads: [] }, not_validated: [], blockers: [], external_effects: [], worktree_clean: true,
  });
  const ticket = ticketText('in-flight', 'exclusive: a.txt', '\n- [ ] works\n');
  assert.deepEqual(checkReceipt({ text: receipt(log), worktree: repo, base, ticketText: ticket }).problems, []);
  assert.match(checkReceipt({ text: receipt({ ...log, path: forged }), worktree: repo, base, ticketText: ticket }).problems.join('\n'), /is not one `goal\.mjs run` recorded/);
});

test('gc returns the clean worktrees of a run no commit has moved for the stale window, and keeps a live run\'s', () => {
  const { repo } = setup();
  init(repo, 'x', 'X', WHO);
  const wt = worktreeGet(repo, 'x');
  assert.equal(gc(repo).items.find((i) => i.what === 'worktree'), undefined, 'a live run keeps its worktree');
  const stale = gc(repo, { now: Date.now() + 100 * 3600 * 1000 }).items.find((i) => i.what === 'worktree');
  assert.deepEqual([stale.run, stale.action, stale.path], ['x', 'return', wt]);
  gc(repo, { apply: true, now: Date.now() + 100 * 3600 * 1000 });
  assert.equal(fs.existsSync(wt), false);
  assert.equal(git(repo, 'branch', '--list', 'goal/x'), 'goal/x', 'the branch keeps every commit');
});

/** dispatched(), with ticket 01's change committed on its branch and its receipt committed: ready for `merge`. */
function readyToMerge() {
  const ctx = dispatched({ one: '- [ ] a.txt says bye (Red at base)\n', two: '- [ ] b.txt says B (Red at base)\n' });
  const { repo, control } = ctx;
  fillIn(repo, control, '01');
  const wt = worktreeGet(repo, 'x', '01');
  const base = git(wt, 'rev-parse', 'HEAD');
  write(path.join(wt, 'a.txt'), 'bye\n');
  git(wt, 'commit', '-qam', 'Refs 01');
  const head = git(wt, 'rev-parse', 'HEAD');
  const { log } = runLogged(wt, 'grep -c bye a.txt');
  write(path.join(control, 'runs/x/tickets/01.receipt.md'), JSON.stringify({
    ticket: '01', conclusion: 'completed', ticket_base: base, head, changed_files: ['a.txt'],
    criteria: [{ criterion: 'a.txt says bye (Red at base)', result: 'pass', evidence: 'grep -c bye a.txt exit 0' }],
    validation: [{ command: 'grep -c bye a.txt', exit: 0, summary: '1', log }],
    review: { cited_fixed: 0, leads: [] }, not_validated: [], blockers: [], external_effects: [], worktree_clean: true,
  }));
  commit(repo, '[x] 01 receipt', ['runs/x/tickets/01.receipt.md']);
  return { ...ctx, head, before: git(ctx.run, 'rev-parse', 'HEAD') };
}

test('merge undoes a landing it cannot finish, and its reset never overwrites an edit made in the run worktree', () => {
  const { repo, control, run, before, head } = readyToMerge();
  // A red suite resets with --keep: an edit to a file the merge did not change survives it.
  assert.throws(() => mergeTicket(repo, 'x', '01', { check: 'echo mine > b.txt; false' }), /suite failed .* goal\/x is back at/);
  assert.deepEqual([git(run, 'rev-parse', 'HEAD'), fs.readFileSync(path.join(run, 'b.txt'), 'utf8')], [before, 'mine\n']);
  git(run, 'checkout', '--', 'b.txt');
  // An edit to a file the merge changed: the reset refuses rather than lose it, and says how to finish by hand.
  assert.throws(() => mergeTicket(repo, 'x', '01', { check: 'echo mine >> a.txt; false' }), /would overwrite uncommitted edits in .* still at the merged head/);
  assert.deepEqual([git(run, 'rev-parse', 'HEAD'), fs.readFileSync(path.join(run, 'a.txt'), 'utf8')], [head, 'bye\nmine\n']);
  git(run, 'checkout', '--', 'a.txt');
  git(run, 'reset', '-q', '--keep', before);
  // Green suite, but the ticket cannot go done (here: an uncommitted tracker edit): the run branch goes back, nothing lands.
  const ticket = path.join(control, 'tracker/x/issues/01-a.md');
  fs.appendFileSync(ticket, 'note\n');
  assert.throws(() => mergeTicket(repo, 'x', '01', { check: 'true' }), /could not be marked done: .*uncommitted edits.*goal\/x is back at/);
  assert.equal(git(run, 'rev-parse', 'HEAD'), before);
  git(control, 'checkout', '--', 'tracker/x/issues/01-a.md');
  // The suite cannot even be logged (a hand edit under logs.txt): undone the same way.
  fs.appendFileSync(path.join(control, 'logs.txt'), 'junk\n');
  assert.throws(() => mergeTicket(repo, 'x', '01', { check: 'true' }), /suite could not run .*logs\.txt has an uncommitted edit.*goal\/x is back at/);
  assert.equal(git(run, 'rev-parse', 'HEAD'), before);
  git(control, 'checkout', '--', 'logs.txt');
  assert.equal(mergeTicket(repo, 'x', '01', { check: 'true' }).landed, `${before}..${head}`);
});

test('sole-writer files: a writer refuses an uncommitted hand edit under it, and a deletion never commits past it', () => {
  const { repo, control } = setup();
  init(repo, 'x', 'X', WHO);
  const runs = registry(control);
  runs[0].status = 'done';
  runs[0].scripts = { sha256: '0'.repeat(64) }; // so pin has something to write
  write(path.join(control, 'runs.json'), `${JSON.stringify(runs, null, 2)}\n`);
  for (const call of [() => init(repo, 'y', 'Y', WHO), () => pin(repo, 'x'), () => adopt(repo, 'x', { agent: 'other', harness: 'test' })]) {
    assert.throws(call, /runs\.json has an uncommitted edit, and it is written only by goal\.mjs init/);
  }
  assert.equal(JSON.parse(git(control, 'show', 'HEAD:runs.json'))[0].status, 'bootstrapping');
  git(control, 'checkout', '--', 'runs.json');
  fs.rmSync(path.join(control, 'runs.json'));
  assert.throws(() => commit(repo, '[x] drop the registry', ['runs.json']), /runs\.json is written only by/);
  git(control, 'checkout', '--', 'runs.json');
  runLogged(repo, 'echo ok');
  fs.appendFileSync(path.join(control, 'logs.txt'), `${'0'.repeat(64)}  /forged.log\n`);
  assert.throws(() => runLogged(repo, 'touch ran'), /logs\.txt has an uncommitted edit/);
  assert.equal(fs.existsSync(path.join(repo, 'ran')), false, 'refused before the command runs');
  assert.doesNotMatch(git(control, 'show', 'HEAD:logs.txt'), /forged/);
});

test('contract probes run the search alone as argv: no shell, no pipeline tail, no flag that runs a program', () => {
  assert.deepEqual(firstStageArgv(`grep -n 'a b' x.txt | wc -l`), ['grep', '-n', 'a b', 'x.txt']);
  assert.deepEqual(firstStageArgv('git grep -nF "foo(" -- src'), ['git', 'grep', '-nF', 'foo(', '--', 'src']);
  for (const shellOnly of ['grep -rn foo src/*.ts', 'grep "$(id)" f', 'grep x f > out', 'grep x ~/f', "grep 'open"]) assert.equal(firstStageArgv(shellOnly), null, shellOnly);
  const victim = path.join(tmp('hard-victim-'), 'victim');
  const { control, drafted } = dispatched({
    one: `- [ ] \`grep -n hello a.txt | sort -o ${victim}\` still matches\n- [ ] \`rg --pre ./x hello a.txt\` matches\n- [ ] \`git grep -nO'touch ${victim}' hello\` matches\n- [ ] \`git grep --open='touch ${victim}' hello\` matches\n- [ ] \`grep -c nosuch a.txt\` counts the new lines\n`,
    two: '- [ ] b.txt says B (Red at base)\n',
  });
  const text = fs.readFileSync(drafted.contract, 'utf8').replace(/<fill: [^>]*>/g, 'none');
  const checked = checkContract({ text, ticketText: fs.readFileSync(path.join(control, 'tracker/x/issues/01-a.md'), 'utf8'), worktree: drafted.worktree });
  assert.equal(fs.existsSync(victim), false, 'a pipeline tail is never run');
  assert.deepEqual(checked.probes.map((p) => [p.command.split(' ')[0], p.exit]), [['grep', 0], ['grep', 1]], 'rg --pre and git grep -O, bundled or abbreviated, are not probed');
  assert.match(checked.problems.join('\n'), /`grep -c nosuch a\.txt` matches nothing at the base/, 'a count of 0 is no match');
});

// A run's ticket failed the contract probe on wording alone ("totals 0" was in no word list), after the take that froze its
// criteria; the way back was stuck, then ready-for-agent, with no record of what the re-plan changed.
test('probe runs before any take; an untouched ticket goes back to ready-for-agent, and a re-plan is put on record', () => {
  const { repo, control, read } = setup();
  init(repo, 'x', 'X', WHO);
  worktreeGet(repo, 'x');
  const first = '- [ ] `grep -c nosuch a.txt` totals 0\n- [ ] `grep -n hello a.txt` still matches\n';
  seedTicket(repo, control, '01-a.md', ticketText('ready-for-agent', 'exclusive: a.txt', `\n${first}`));
  seedTicket(repo, control, '02-b.md', ticketText('blocked', 'exclusive: b.txt', '\n- [ ] b.txt says B (Red at base)\n').replace('None', '01'));
  const before = probe(repo, 'x');
  assert.deepEqual([before.ok, before.tickets.map((t) => t.id)], [false, ['01', '02']], 'every ticket not yet dispatched is probed, on the run head');
  assert.match(before.tickets[0].problems[0], /matches nothing at the base and the criterion declares neither `\(Red at base: …\)` nor `\(Absent: …\)`/);
  // The note decides, never the wording.
  seedTicket(repo, control, '01-a.md', ticketText('ready-for-agent', 'exclusive: a.txt', `\n${first.replace('totals 0', 'totals 0 (Absent: the marker is gone)')}`));
  assert.equal(probe(repo, 'x', '01').ok, true);
  assert.throws(() => probe(repo, 'x', 'typo'), /ticket number must be digits, got typo/, 'a typo never probes every ticket');
  // Tickets are cut from the run branch: an uncommitted edit or another branch in the run worktree proves nothing.
  const runTree = JSON.parse(read('runs/x/worktrees.json')).run;
  write(path.join(runTree.path, 'a.txt'), 'nosuch\n');
  assert.throws(() => probe(repo, 'x', '01'), /has uncommitted changes/);
  git(runTree.path, 'checkout', '--', 'a.txt');
  git(runTree.path, 'switch', '-q', '-c', 'side');
  assert.throws(() => probe(repo, 'x', '01'), new RegExp(`is on side, not ${runTree.branch}`));
  git(runTree.path, 'switch', '-q', runTree.branch);

  assert.deepEqual(take(repo, 'x', 1), ['01']);
  prepareTicket(repo, 'x', '01');
  assert.throws(() => setStatus(repo, 'x', '01', 'ready-for-agent'), /needs its reason/);
  setStatus(repo, 'x', '01', 'ready-for-agent', { reason: 'not dispatched: criterion 2 names the wrong word' });
  assert.equal(fs.existsSync(path.join(control, 'runs/x/tickets/01.goal.md')), false, 'the contract drafted from the old criteria is gone');
  assert.equal(JSON.parse(read('runs/x/worktrees.json')).t01.state, 'returned');
  assert.match(git(control, 'log', '-1', '--format=%s', '--', 'tracker/x/issues/01-a.md'), /ticket 01 → ready-for-agent: not dispatched: criterion 2/);
  seedTicket(repo, control, '01-a.md', read('tracker/x/issues/01-a.md').replace('`grep -n hello a.txt` still matches', '`grep -n hello a.txt` matches once'));
  assert.deepEqual(take(repo, 'x', 1), ['01']);
  assert.match(read('tracker/x/issues/01-a.md'), /^\*\*Re-planned:\*\* criteria changed since the dispatch at [0-9a-f]{8}: \+"`grep -n hello a\.txt` matches once", -"`grep -n hello a\.txt` still matches"$/m);
  assert.deepEqual(next(control, 'x').replanned.map((r) => r.id), ['01'], 'the hand-back lists it');
  assert.deepEqual(sinceDispatch(path.join(control, 'tracker/x/issues/01-a.md')), [], 'the new dispatch is the baseline');

  // A ticket a worker has been on never goes back this way.
  prepareTicket(repo, 'x', '01');
  write(path.join(control, 'runs/x/tickets/01.status.md'), 'heartbeat: now\n');
  commit(repo, '[x] t01 status', ['runs/x/tickets/01.status.md']);
  assert.throws(() => setStatus(repo, 'x', '01', 'ready-for-agent', { reason: 'not dispatched' }), /it has a status file.*a worker has been on it/);
});

test('a failed undispatch leaves the ticket in flight with its contract, and the same command runs again', () => {
  const { repo, control, read } = setup();
  init(repo, 'x', 'X', WHO);
  worktreeGet(repo, 'x');
  seedTicket(repo, control, '01-a.md', ticketText('ready-for-agent', 'exclusive: a.txt', '\n- [ ] a.txt says bye (Red at base)\n'));
  const contract = path.join(control, 'runs/x/tickets/01.goal.md');
  const status = () => read('tracker/x/issues/01-a.md').match(/^\*\*Status:\*\* (\S+)/m)[1];
  assert.deepEqual(take(repo, 'x', 1), ['01']);
  prepareTicket(repo, 'x', '01');
  const { path: tree, branch } = JSON.parse(read('runs/x/worktrees.json')).t01;
  // The tree goes back before ready-for-agent is published: a tree that cannot go back keeps the ticket in flight.
  git(repo, 'worktree', 'lock', tree);
  assert.throws(() => setStatus(repo, 'x', '01', 'ready-for-agent', { reason: 'not dispatched' }));
  assert.equal(status(), 'in-flight');
  assert.equal(fs.existsSync(contract), true, 'the contract stays with the ticket in flight');
  git(repo, 'worktree', 'unlock', tree);
  setStatus(repo, 'x', '01', 'ready-for-agent', { reason: 'not dispatched' });
  assert.equal(status(), 'ready-for-agent');
  assert.equal(JSON.parse(read('runs/x/worktrees.json')).t01.state, 'returned');
  assert.equal(spawnSync('git', ['-C', repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).status, 1, 'its branch is gone, so the next dispatch cuts a fresh one');
  // A status commit that fails puts the deleted contract back.
  assert.deepEqual(take(repo, 'x', 1), ['01']);
  prepareTicket(repo, 'x', '01');
  worktreeReturn(repo, 'x', '01');
  const lock = path.join(control, '.git', 'index.lock');
  write(lock, '');
  assert.throws(() => setStatus(repo, 'x', '01', 'ready-for-agent', { reason: 'not dispatched' }));
  fs.rmSync(lock);
  assert.equal(fs.existsSync(contract), true, 'the rollback restored the contract');
  assert.equal(git(control, 'status', '--porcelain'), '', 'nothing is left half-done in the control plane');
  setStatus(repo, 'x', '01', 'ready-for-agent', { reason: 'not dispatched' });
  assert.equal(fs.existsSync(contract), false);
  // A worker's commit on the branch of a tree already returned keeps the ticket in flight: the branch is not deleted.
  assert.deepEqual(take(repo, 'x', 1), ['01']);
  prepareTicket(repo, 'x', '01');
  const worked = JSON.parse(read('runs/x/worktrees.json')).t01;
  write(path.join(worked.path, 'a.txt'), 'bye\n');
  git(worked.path, 'commit', '-qam', 'Refs 01 work');
  worktreeReturn(repo, 'x', '01');
  assert.throws(() => setStatus(repo, 'x', '01', 'ready-for-agent', { reason: 'not dispatched' }), /its branch \S+ is at [0-9a-f]{12}, not its ticket base/);
  assert.equal(spawnSync('git', ['-C', repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${worked.branch}`]).status, 0, 'the work is kept');
});

// Workers proved "green at an intermediate commit" and "the test kills this mutant" with hand-rolled exports and scripts in
// the run's tmp folder, which cleanup then deleted under the receipts that cite them.
test('run --at, --mutation and --script make that evidence without a dirty tree or a script cleanup deletes', () => {
  const kinds = '- [ ] a.txt says bye (Red at base)\n- [ ] the check fails when a.txt loses bye (Mutation: the line is dropped)\n- [ ] the first commit alone says bye (At commit: the first)\n';
  const { repo, control } = dispatched({ one: kinds, two: '- [ ] b.txt says B (Red at base)\n' });
  fillIn(repo, control, '01');
  const wt = worktreeGet(repo, 'x', '01');
  const base = git(wt, 'rev-parse', 'HEAD');
  write(path.join(wt, 'a.txt'), 'bye\n');
  git(wt, 'commit', '-qam', 'Refs 01 first');
  const first = git(wt, 'rev-parse', 'HEAD');
  write(path.join(wt, 'a.txt'), 'bye\nbye again\n');
  git(wt, 'commit', '-qam', 'Refs 01 second');
  write(path.join(wt, 'a.txt'), 'hi\n');
  const patch = path.join(tmp('hard-patch-'), 'drop.patch');
  write(patch, `${git(wt, 'diff')}\n`);
  git(wt, 'checkout', '--', 'a.txt');
  const ticketText = fs.readFileSync(path.join(control, 'tracker/x/issues/01-a.md'), 'utf8');
  const checked = (...runs) => checkReceipt({
    worktree: wt, base, ticketText,
    text: JSON.stringify({
      ticket: '01', conclusion: 'completed', ticket_base: base, head: git(wt, 'rev-parse', 'HEAD'), changed_files: ['a.txt'],
      criteria: kinds.trim().split('\n').map((c) => ({ criterion: c.slice(6), result: 'pass', evidence: 'the logs below' })),
      validation: runs.map(([command, r]) => ({ command, exit: r.exit, summary: '', log: r.log })),
      review: { cited_fixed: 0, leads: [] }, not_validated: [], blockers: [], external_effects: [], worktree_clean: true,
    }),
  }).problems.join(' | ');
  const plain = ['grep -c bye a.txt', runLogged(wt, 'grep -c bye a.txt')];
  assert.match(checked(plain), /`\(Mutation: …\)` criterion but no validation is a `goal\.mjs run --mutation.*`\(At commit: …\)` criterion but no validation is a `goal\.mjs run --at/);
  const mutant = ['grep -c bye a.txt', runLogged(wt, 'grep -c bye a.txt', { mutation: patch })];
  assert.equal(mutant[1].exit, 1, 'the check fails on the mutated tree');
  assert.equal(git(wt, 'status', '--porcelain'), '', 'the ticket worktree was never touched');
  assert.match(fs.readFileSync(mutant[1].log.path, 'utf8'), /goal\.mjs run --mutation \(sha256 [0-9a-f]{64}\), applied at [0-9a-f]{40}:\n[\s\S]*\+hi/, 'the log keeps the patch');
  const early = ['grep -c again a.txt', runLogged(wt, 'grep -c again a.txt', { at: first })];
  assert.equal(early[1].exit, 1, 'the first commit has no second line: the command ran at that commit');
  assert.throws(() => runLogged(wt, 'true', { at: 'nosuch' }), /is no commit of this branch/);
  assert.throws(() => runLogged(wt, 'true', { mutation: path.join(wt, 'b.txt') }), /does not apply/);
  assert.equal(checked(plain, mutant, early), '');
  // A mutant the check does not fail on survived: that log proves nothing.
  write(path.join(wt, 'a.txt'), 'bye\nbye again\nextra\n');
  const kept = path.join(tmp('hard-patch-'), 'keep.patch');
  write(kept, `${git(wt, 'diff')}\n`);
  git(wt, 'checkout', '--', 'a.txt');
  const survived = ['grep -c bye a.txt', runLogged(wt, 'grep -c bye a.txt', { mutation: kept })];
  assert.equal(survived[1].exit, 0);
  assert.match(checked(plain, survived, early), /`\(Mutation: …\)` criterion but no validation is a `goal\.mjs run --mutation <patch> -- <command>` log that failed/);
  // A scratch tree whose checkout fails is removed all the same.
  const hooks = tmp('hard-hooks-');
  write(path.join(hooks, 'post-checkout'), '#!/bin/sh\nexit 1\n');
  fs.chmodSync(path.join(hooks, 'post-checkout'), 0o755);
  git(wt, 'config', 'core.hooksPath', hooks);
  try {
    assert.throws(() => runLogged(wt, 'true', { at: 'HEAD' }));
  } finally {
    git(wt, 'config', '--unset', 'core.hooksPath');
  }
  assert.equal(git(wt, 'worktree', 'list').split('\n').some((l) => l.includes('goal-run-')), false, 'no scratch worktree is left behind');
  // A proof script under the run's tmp folder is evidence only when the log keeps its text.
  const script = path.join(control, 'tmp', 'x', 'proof.sh');
  write(script, 'grep -c bye a.txt\n');
  const bare = [`sh ${script}`, runLogged(wt, `sh ${script}`)];
  assert.match(checked(plain, mutant, early, bare), /runs a script under .*tmp.*`goal\.mjs run --script <file> -- <command>`/);
  const saved = [`sh ${script}`, runLogged(wt, `sh ${script}`, { script })];
  assert.match(fs.readFileSync(saved[1].log.path, 'utf8'), /^goal\.mjs run --script proof\.sh \(sha256 [0-9a-f]{64}\):\ngrep -c bye a\.txt\n/);
  assert.equal(checked(plain, mutant, early, saved), '');
  // --script keeps the file the command runs, never another one.
  const decoy = path.join(control, 'tmp', 'x', 'decoy.sh');
  write(decoy, 'true\n');
  assert.throws(() => runLogged(wt, `sh ${script}`, { script: decoy }), /--script .*decoy\.sh is not the file the command runs/);
  // A scratch tree resolves a relative script against itself, not this worktree: --at and --mutation need its absolute path.
  write(path.join(wt, 'p.sh'), 'grep -c bye a.txt\n');
  assert.throws(() => runLogged(wt, 'sh p.sh', { at: 'HEAD', script: path.join(wt, 'p.sh') }), /by its absolute path, since --at and --mutation run in a scratch tree/);
  fs.rmSync(path.join(wt, 'p.sh'));
  // Named only as an argument, the decoy is not what ran.
  assert.throws(() => runLogged(wt, `sh ${script} ${decoy}`, { script: decoy }), /--script .*decoy\.sh is not the file the command runs \(.*proof\.sh\)/);
  // An option between the interpreter and the file runs something else: stdin, inline code.
  for (const command of [`sh -s ${script}`, `node --eval=0 -- ${script}`, `python3 -m ${script}`]) assert.throws(() => runLogged(wt, command, { script }), /is not the file the command runs \(none\)/, command);
  // A quoted path keeps its spaces.
  const spaced = path.join(control, 'tmp', 'x', 'my proof.sh');
  write(spaced, 'grep -c bye a.txt\n');
  assert.equal(runLogged(wt, `sh '${spaced}'`, { script: spaced }).exit, 0);
});

// A run's hand-back was one free-text event line: it left out the two pushes the run had made and cited its grant by id.
test('the hand-back is written from state: grants with the owner\'s words, pushes the guard allowed, tickets not done, extra gates', () => {
  const { repo, control, read } = setup();
  ownerSays('/to-auto X and push the branch to the lab remote');
  init(repo, 'x', 'X', WHO);
  grant(repo, 'x', ['push:lab'], 'push the branch to the lab remote');
  // Effects name the run whose grant allowed them: another run of the session, or a torn line, never reaches this hand-back.
  fs.writeFileSync(path.join(process.env.TO_AUTO_SESSIONS, `${WHO.agent}.effects.jsonl`), [
    { at: '2026-01-01T00:00:00.000Z', targets: ['push:lab'], runs: ['x'], state: control, command: 'git push lab HEAD' },
    { at: '2026-01-01T00:00:01.000Z', targets: ['push:origin'], runs: ['other'], state: control, command: 'git push origin other' },
  ].map((e) => JSON.stringify(e)).join('\n') + '\n{torn\n');
  seedTicket(repo, control, '01-a.md', ticketText('ready-for-agent', 'exclusive: a.txt'));
  setStatus(repo, 'x', '01', 'stuck', { reason: 'parked for the next run' });
  event(repo, 'x', 'gate', 'external review: escalate, no defect named');
  event(repo, 'x', 'side', 'owner asked to run the dev app');
  handback(repo, 'x');
  const text = read('runs/x/handback.md');
  assert.match(text, /^# Hand-back: X\n\n- mode: branch /);
  assert.match(text, /## Grants[^\n]*\n- push:lab: "push the branch to the lab remote" \(owner 2026-01-01T00:00:00\.000Z\)/);
  assert.match(text, /## Pushes and PR writes the guard allowed\n- 2026-01-01T00:00:00\.000Z push:lab: `git push lab HEAD`\n\n/);
  assert.match(text, /## Tickets not done\n- 01 stuck: parked for the next run/);
  assert.match(text, /## Guarded files changed[^\n]*\n- none/);
  assert.match(text, /\[gate\] external review: escalate, no defect named/);
  assert.match(text, /\[side\] owner asked to run the dev app/);
  // The orchestrator's judgment goes below the line and survives a refresh; state that moved makes the file stale.
  fs.appendFileSync(path.join(control, 'runs/x/handback.md'), 'Judgment: the stuck ticket is safe to leave.\n');
  commit(repo, '[x] hand-back notes', ['runs/x/handback.md']);
  assert.equal(handbackFresh(read('runs/x/handback.md'), handbackText(repo, control, 'x')), true);
  // The wall clock moving is no change of state.
  const registry = path.join(control, 'runs.json');
  const runs = JSON.parse(fs.readFileSync(registry, 'utf8'));
  runs.find((r) => r.slug === 'x').started = new Date(Date.parse(runs.find((r) => r.slug === 'x').started) - 5 * 60_000).toISOString();
  fs.writeFileSync(registry, `${JSON.stringify(runs, null, 2)}\n`);
  assert.notEqual(read('runs/x/handback.md').startsWith(handbackText(repo, control, 'x')), true, 'the used: line moved');
  assert.equal(handbackFresh(read('runs/x/handback.md'), handbackText(repo, control, 'x')), true);
  event(repo, 'x', 'gate', 'second gate: pass');
  assert.equal(handbackFresh(read('runs/x/handback.md'), handbackText(repo, control, 'x')), false, 'stale: the tick of 9 refuses it');
  handback(repo, 'x');
  assert.match(read('runs/x/handback.md'), /second gate: pass[\s\S]*Judgment: the stuck ticket is safe to leave\.\n$/);
  fs.rmSync(path.join(process.env.TO_AUTO_SESSIONS, `${WHO.agent}.effects.jsonl`));
  ownerSays();
});

test('TARGET_DIVERGED: a supervisor run registered before init recorded its target is not diffed against main', () => {
  const { repo, control } = setup();
  init(repo, 'x', 'X', WHO);
  const wt = worktreeGet(repo, 'x');
  write(path.join(wt, 'a.txt'), 'A\n');
  git(wt, 'commit', '-qam', 'run changes a');
  write(path.join(repo, 'a.txt'), 'E\n');
  git(repo, 'commit', '-qam', 'main changes a');
  assert.deepEqual(codes(control), ['TARGET_DIVERGED']);
  editRegistry(control, (e) => { delete e.target; e.mode = 'supervisor'; });
  assert.deepEqual(codes(control), [], 'its run branch is its target');
});

test('TICKET_IDLE: a goal.mjs run or with-lock in the ticket worktree is a worker sign, while it runs and when it ends', () => {
  const { repo, control } = setup();
  init(repo, 'x', 'X', WHO);
  seedTicket(repo, control, '01-a.md', ticketText('ready-for-agent', 'exclusive: a.txt'));
  take(repo, 'x', 1);
  const runWt = worktreeGet(repo, 'x');
  const wt = worktreeGet(repo, 'x', '01');
  const later = Date.now() + 45 * 60 * 1000;
  const idle = () => codes(control, { now: later, staleHours: 24 });
  const liveOf = (cwd) => path.join(git(cwd, 'rev-parse', '--absolute-git-dir'), 'goal-live');
  const cli = (cwd, ...args) => spawnSync(process.execPath, [GOAL, ...args], { cwd, encoding: 'utf8' });
  const aged = (dir, at) => fs.utimesSync(dir, at / 1000, at / 1000);
  assert.deepEqual(idle(), ['TICKET_IDLE']);

  // The run that tripped the alert on 2026-11-09: 19 minutes of integration tests, no commit, no heartbeat.
  const during = cli(wt, 'run', '--', 'ls "$(git rev-parse --absolute-git-dir)/goal-live"');
  assert.equal(during.status, 0, during.stderr);
  assert.match(during.stdout, /^\d+$/m, 'a run marks its pid in the worktree git dir while the command runs');
  const whole = cli(wt, 'run', '--', 'cd "$(git rev-parse --absolute-git-dir)/goal-live" && ls -a && cat [0-9]*');
  assert.match(whole.stdout, /\d{2}:\d{2}:\d{2} \d{4}/, 'the mark holds its process start time, and no half-written file sits beside it');
  assert.doesNotMatch(whole.stdout, /\.tmp/);
  assert.deepEqual(fs.readdirSync(liveOf(wt)), [], 'and takes the mark away when it ends');
  assert.equal(git(wt, 'status', '--porcelain'), '', 'the mark never dirties the worktree');
  assert.deepEqual(idle(), ['TICKET_IDLE'], 'a run that ended 45 minutes ago is no worker');
  aged(liveOf(wt), later - 60 * 1000);
  assert.deepEqual(idle(), [], 'a run that ended a minute ago is a worker');
  aged(liveOf(wt), later - 45 * 60 * 1000);

  const waiting = cli(wt, 'with-lock', 'integration', '--', 'ls', liveOf(wt));
  assert.match(waiting.stdout, /^\d+$/m, 'a command holding a lock is marked too');

  // Alive: this test process, marked as a run in the ticket worktree would mark itself.
  write(path.join(liveOf(wt), String(process.pid)), started(process.pid));
  aged(liveOf(wt), later - 45 * 60 * 1000);
  assert.deepEqual(idle(), [], 'a run still going counts as now');
  const hung = (later - 3 * 3600 * 1000) / 1000;
  fs.utimesSync(path.join(liveOf(wt), String(process.pid)), hung, hung);
  aged(liveOf(wt), later - 3 * 3600 * 1000);
  assert.deepEqual(idle(), ['TICKET_IDLE'], 'a command alive for three hours is hung: it hides a dead ticket for two hours, not for ever');
  write(path.join(liveOf(wt), String(process.pid)), 'Thu Jan  1 00:00:00 1970');
  assert.deepEqual(idle(), ['TICKET_IDLE'], 'a killed run whose pid another process took is no worker');
  cli(wt, 'run', '--', 'true');
  assert.deepEqual(fs.readdirSync(liveOf(wt)), [], 'the next run clears a dead mark');

  // Attribution: activity in another worktree (the run worktree shares the ticket base) says nothing about this ticket.
  cli(runWt, 'run', '--', 'true');
  aged(liveOf(runWt), later - 60 * 1000);
  aged(liveOf(wt), later - 45 * 60 * 1000);
  assert.deepEqual(idle(), ['TICKET_IDLE']);

  // `ps` failing to start (fork pressure) says nothing about a process: its mark stays, and still counts.
  const mark = path.join(liveOf(wt), String(process.pid));
  write(mark, started(process.pid));
  aged(liveOf(wt), later - 45 * 60 * 1000);
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-nops-'));
  fs.symlinkSync(execFileSync('which', ['git'], { encoding: 'utf8' }).trim(), path.join(bin, 'git'));
  const PATH = process.env.PATH;
  process.env.PATH = bin;
  try {
    assert.deepEqual(idle(), [], 'an unknown process is not a dead one');
    markedLive(wt, () => {});
    assert.ok(fs.existsSync(mark), 'and the next command does not clear its mark');
  } finally {
    process.env.PATH = PATH;
    delete process.env.GOAL_LIVE_PIDS;
  }
  // A marks folder that cannot be listed is no crash in `check`.
  fs.rmSync(liveOf(wt), { recursive: true, force: true });
  write(liveOf(wt), 'not a folder');
  assert.deepEqual(idle(), ['TICKET_IDLE']);
  // A ticket worktree that is gone answers nothing: the repo around its path is not the ticket.
  fs.rmSync(liveOf(wt));
  fs.rmSync(path.join(wt, '.git'));
  const around = spawnSync('git', ['-C', wt, 'rev-parse', '--absolute-git-dir'], { encoding: 'utf8' });
  if (around.status === 0) write(path.join(around.stdout.trim(), 'goal-live', String(process.pid)), started(process.pid));
  assert.deepEqual(idle(), ['TICKET_IDLE']);
});

test('TICKET_IDLE names the newest sign, and a ticket whose completed receipt is waiting is told to land it', () => {
  const { repo, control } = setup();
  init(repo, 'x', 'X', WHO);
  seedTicket(repo, control, '01-a.md', ticketText('ready-for-agent', 'exclusive: a.txt'));
  take(repo, 'x', 1);
  const later = Date.now() + 45 * 60 * 1000;
  const message = () => checkRun(control, 'x', { now: later, staleHours: 24 }).problems.find((p) => p.code === 'TICKET_IDLE').message;
  assert.match(message(), /for 45m \(last sign: a ticket commit;/);
  assert.match(message(), /if no worker owns it, kill any recorded pid and re-dispatch it/);
  const flight = path.join(control, 'runs/x/tickets/01.status.md');
  write(flight, 'heartbeat: then\n');
  fs.utimesSync(flight, (later - 40 * 60 * 1000) / 1000, (later - 40 * 60 * 1000) / 1000);
  assert.match(message(), /for 40m \(last sign: a heartbeat in tickets\/01\.status\.md;/);
  write(path.join(control, 'runs/x/tickets/01.receipt.md'), `done\n\n${JSON.stringify({ ticket: '01', conclusion: 'completed' })}\n`);
  commit(repo, '[x] 01 receipt', ['runs/x/tickets/01.receipt.md']);
  assert.match(message(), /its committed receipt says completed: land it with `goal\.mjs merge x 01`/);
  assert.doesNotMatch(message(), /kill any recorded pid/, 'a finished worker is not a dead one');
});

test('guarded: a red-at-base criterion naming a path its own ticket lists as guarded holds that ticket back, and merge says what guarded means', () => {
  const needs = '- [ ] `git grep -c CHECK -- db/migrations/001.sql` counts 3 (Red at base: no such file)\n';
  const { repo, control } = setup();
  init(repo, 'x', 'X; migrations under db/migrations are in scope here', WHO);
  seedTicket(repo, control, '01-a.md', ticketText('ready-for-agent', 'exclusive: a.txt ; guarded: db/migrations/', `\n${needs}`));
  seedTicket(repo, control, '09-z.md', ticketText('ready-for-agent', 'exclusive: z.txt'));
  const gate = frontier(control, 'x');
  assert.deepEqual([gate.frontier, gate.malformed], [['09'], []], 'one such ticket never closes the tracker for the rest');
  assert.match(gate.held[0].problems[0], /is red at base and names db\/migrations\/001\.sql, which its Claims line lists as guarded \(off limits.*claimed exclusive/);
  assert.throws(() => setStatus(repo, 'x', '01', 'in-flight'), /ticket 01 is held off the frontier: .*lists as guarded/);
  assert.deepEqual(codes(control), ['TICKET_HELD'], 'check and next say so too');
  assert.deepEqual(take(repo, 'x', 5), ['09']);
  seedTicket(repo, control, '01-a.md', ticketText('ready-for-agent', 'exclusive: a.txt, db/migrations/001.sql ; guarded: .github/', `\n${needs}`));
  assert.match(frontier(control, 'x').held[0].problems[0], /claims db\/migrations\/001\.sql \(CI or migration\) with no grant/, 'a migration is changed only under the owner\'s grant, planned or not');
  grant(repo, 'x', ['db/migrations/'], 'migrations under db/migrations are in scope');
  assert.equal(frontier(control, 'x').held, undefined, 'granted and claimed exclusive: nothing holds it');
  // Criteria that read or protect a guarded path ask for no edit there: only red at base means the ticket must change it.
  const reads = [
    'the handler reads the columns db/migrations/0003_users.sql defines',
    'no file under db/migrations/ is modified',
    'db/migrations/ stays untouched',
    '`git diff --name-only main...HEAD -- db/migrations/` prints nothing: no migration is written',
    'CI (.github/workflows/ci.yml) passes',
  ].map((c) => `- [ ] ${c}\n`).join('');
  seedTicket(repo, control, '01-a.md', ticketText('ready-for-agent', 'exclusive: a.txt ; guarded: db/migrations/, .github/', `\n${reads}`));
  assert.equal(frontier(control, 'x').held, undefined);
  // A top-level guarded file is a path too, though it has no slash.
  seedTicket(repo, control, '01-a.md', ticketText('ready-for-agent', 'exclusive: a.txt ; guarded: package.json', '\n- [ ] package.json gains a `lint` script (Red at base: no such script)\n'));
  assert.match(frontier(control, 'x').held[0].problems[0], /names package\.json, which its Claims line lists as guarded/);
  // The path is claimed exclusive as the hold advises: a broader guarded claim beside it holds nothing (merge lands it).
  seedTicket(repo, control, '01-a.md', ticketText('ready-for-agent', 'exclusive: a.txt, db/migrations/001.sql ; guarded: db/migrations/', `\n${needs}`));
  assert.equal(frontier(control, 'x').held, undefined);
  seedTicket(repo, control, '01-a.md', ticketText('ready-for-agent', 'exclusive: a.txt ; guarded: package.json', '\n- [ ] package.json gains a `lint` script (Red at base: no such script)\n'));
  // Only a ticket not yet dispatched is held: one already in flight is past this gate.
  write(path.join(control, 'tracker/x/issues/02-b.md'), ticketText('in-flight', 'exclusive: b.txt ; guarded: db/migrations/', `\n${needs}`));
  rawCommit(control, '[x] fixture: a ticket dispatched by an older goal.mjs');
  assert.deepEqual(frontier(control, 'x').held.map((h) => h.id), ['01']);

  const m = dispatched({ one: '- [ ] a.txt says bye (Red at base)\n', two: '- [ ] b.txt says B (Red at base)\n', claims: 'exclusive: a.txt ; guarded: b.txt' });
  fillIn(m.repo, m.control, '01');
  const wt = worktreeGet(m.repo, 'x', '01');
  const base = git(wt, 'rev-parse', 'HEAD');
  write(path.join(wt, 'a.txt'), 'bye\n');
  write(path.join(wt, 'b.txt'), 'B\n');
  git(wt, 'commit', '-qam', 'Refs 01');
  const { log } = runLogged(wt, 'grep -c bye a.txt');
  write(path.join(m.control, 'runs/x/tickets/01.receipt.md'), JSON.stringify({
    ticket: '01', conclusion: 'completed', ticket_base: base, head: git(wt, 'rev-parse', 'HEAD'), changed_files: ['a.txt', 'b.txt'],
    criteria: [{ criterion: 'a.txt says bye (Red at base)', result: 'pass', evidence: 'grep -c bye a.txt exit 0' }],
    validation: [{ command: 'grep -c bye a.txt', exit: 0, summary: '1', log }],
    review: { cited_fixed: 0, leads: [] }, not_validated: [], blockers: [], external_effects: [], worktree_clean: true,
  }));
  commit(m.repo, '[x] 01 receipt', ['runs/x/tickets/01.receipt.md']);
  assert.throws(() => mergeTicket(m.repo, 'x', '01', { check: 'true' }), /touched b\.txt \(guarded\): an unclaimed edit.*`guarded` in a Claims line means off limits.*goal\.mjs grant x b\.txt -- "<their words>"`.*goal\.mjs claim x 01 exclusive b\.txt/);
});

test('commit writes the run prefix itself when every path names one run, and still refuses a subject no path explains', () => {
  const { repo, control } = setup();
  init(repo, 'x', 'X', WHO);
  const cli = (...args) => spawnSync(process.execPath, [GOAL, 'commit', ...args], { cwd: repo, encoding: 'utf8' });
  fs.appendFileSync(path.join(control, 'runs/x/log.md'), 'a\n');
  write(path.join(control, 'runs/x/tickets/01.status.md'), 'slice 1\n');
  // Workers typed their own subject on heartbeat after heartbeat: three refusals in one live run.
  const beat = cli('-m', 't01 status: slice 1', path.join(control, 'runs/x/tickets/01.status.md'), 'runs/x/log.md');
  assert.equal(beat.status, 0, beat.stderr);
  assert.equal(git(control, 'log', '-1', '--format=%s'), '[x] t01 status: slice 1');
  fs.appendFileSync(path.join(control, 'runs/x/log.md'), 'b\n');
  write(path.join(control, 'runs/y/notes.md'), 'n\n');
  assert.match(cli('-m', 'two runs', 'runs/x/log.md', 'runs/y/notes.md').stderr, /commit subject must start with \[<slug>\]/);
  assert.equal(cli('-m', 'registry', 'runs.json').status, 2, 'a path outside any run names no run');
  assert.equal(cli('-m', '[x] typed in full', 'runs/x/log.md').status, 0);
  assert.equal(git(control, 'log', '-1', '--format=%s'), '[x] typed in full');
});

test('a call goal.mjs cannot read prints the usage of that command, not of all forty', () => {
  const { repo } = setup();
  const bad = spawnSync(process.execPath, [GOAL, 'commit', 'x', 'a message with no -m'], { cwd: repo, encoding: 'utf8' });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /^usage: goal\.mjs commit -m <msg> <file>\.\.\.$/m);
  assert.doesNotMatch(bad.stderr, /preflight|worktree get/);
  const unknown = spawnSync(process.execPath, [GOAL, 'no-such-command'], { cwd: repo, encoding: 'utf8' });
  assert.match(unknown.stderr, /preflight/, 'an unknown command still gets the whole list');
  assert.notEqual(fs.statSync(GOAL).mode & 0o111, 0, 'goal.mjs runs as a command: `$G check` word-splits in no shell');
  const lint = (...args) => spawnSync(process.execPath, [path.join(import.meta.dirname, 'receipt-lint.mjs'), ...args], { cwd: repo, encoding: 'utf8' });
  for (const args of [['--help'], ['no-such-receipt.md']]) {
    assert.equal(lint(...args).status, 2, `receipt-lint ${args[0]}`);
    assert.match(lint(...args).stderr, /^usage: receipt-lint\.mjs <receipt file>/m);
    assert.doesNotMatch(lint(...args).stderr, /ENOENT|at node:/, 'a worker asking for help reads usage, not a stack');
  }
});

// A run wrote "(source: owner)" on a decision of its own ("Reading by the orchestrator") and the grant command took it
// for four guarded files the owner never named.
test('grant: only words the owner wrote grant a target, and only a target those words name', () => {
  const { repo, control, read } = setup();
  ownerSays();
  init(repo, 'x', 'Build the jobs table with its migration', WHO);
  seedTicket(repo, control, '01-a.md', ticketText('ready-for-agent', 'exclusive: a.txt, db/migrations/001.sql'));
  seedTicket(repo, control, '02-b.md', ticketText('ready-for-agent', 'exclusive: b.txt'));
  const gate = frontier(control, 'x');
  assert.deepEqual([gate.frontier, gate.malformed, gate.held.map((h) => h.id)], [['02'], [], ['01']], 'a planned migration waits for its grant; the rest of the tracker stays open');
  assert.match(gate.held[0].problems[0], /goal\.mjs grant x db\/migrations\/001\.sql -- "<their words>"/);

  assert.throws(() => grant(repo, 'x', ['db/migrations/'], 'the owner said anything goes here'), /is not something the owner wrote/);
  assert.throws(() => grant(repo, 'x', ['db/migrations/'], 'migration'), /is not something the owner wrote/, 'one word out of a sentence proves nothing');
  assert.throws(() => grant(repo, 'x', ['.github/workflows/ci.yml'], 'Build the jobs table'), /do not name \.github\/workflows\/ci\.yml/);
  assert.throws(() => grant(repo, 'x', ['push:origin'], 'jobs table with its migration'), /do not name push:origin/);
  assert.throws(() => grant(repo, 'x', ['../etc'], 'Build the jobs table'), /repo-relative/);
  assert.throws(() => grant(repo, 'x', ['.'], 'Build the jobs table'), /repo-relative/, 'the whole repo is no path to grant');
  // A grant typed into runs.json quotes no owner: the planned migration stays held.
  const registryFile = path.join(control, 'runs.json');
  const handTyped = JSON.parse(fs.readFileSync(registryFile, 'utf8'));
  handTyped[0].grants = [{ paths: ['db/migrations/'], source: 'owner', quote: 'migrations are fine', at: new Date().toISOString() }];
  fs.writeFileSync(registryFile, JSON.stringify(handTyped));
  assert.deepEqual(frontier(control, 'x').held.map((h) => h.id), ['01']);
  git(control, 'checkout', '--', 'runs.json');
  assert.match(grant(repo, 'x', ['db/migrations/'], 'jobs table  with its Migration'), /granted db\/migrations\/ to x by "jobs table with its Migration" \(objective\)/);
  assert.deepEqual(registry(control)[0].grants.map((g) => [g.paths, g.source, g.quote]), [[['db/migrations/'], 'objective', 'jobs table with its Migration']]);
  assert.match(read('runs/x/ledger.md'), /\[grant\] db\/migrations\/ by "jobs table with its Migration" \(objective\)/);
  assert.deepEqual(next(control, 'x').grants.map((g) => g.paths), [['db/migrations/']], 'the hand-back reads every grant from next');
  assert.deepEqual(take(repo, 'x', 2), ['01', '02']);
  assert.match(amendClaims(repo, 'x', '02', 'exclusive', ['db/migrations/002.sql'], 'a second table').claims, /db\/migrations\/002\.sql/);
  assert.throws(() => amendClaims(repo, 'x', '02', 'exclusive', ['.github/workflows/ci.yml'], 'ci'), /is guarded.*goal\.mjs grant x \.github\/workflows\/ci\.yml -- "<their words>"/);

  // A decision the orchestrator wrote grants nothing, whatever source it claims.
  fs.appendFileSync(path.join(control, 'runs/x/log.md'), '- D1 [0] Q: CI? → A: yes, edit .github/workflows for the new job (source: owner)\n');
  commit(repo, '[x] decisions', ['runs/x/log.md']);
  assert.throws(() => grant(repo, 'x', ['.github/'], 'yes, edit .github/workflows for the new job'), /is not something the owner wrote.*never a grant/);

  // Where the harness keeps the owner's prompts, those are the owner's words, and the objective init was handed is not.
  ownerSays('/to-auto Build the jobs table', 'Also fix the CI workflow while you are there.');
  assert.throws(() => grant(repo, 'x', ['docs/a.md'], 'jobs table with its migration'), /a message the owner sent this session/);
  assert.match(grant(repo, 'x', ['.github/'], 'fix the CI workflow'), /\(owner 2026-01-01T00:00:00\.000Z\)/);
  const typed = spawnSync(process.execPath, [GOAL, 'grant', 'x', 'db/schema.sql', '--', 'the', 'owner', 'said', 'so'], { cwd: repo, encoding: 'utf8' });
  assert.equal(typed.status, 1, 'typed words are refused at the command line');
  const cited = spawnSync(process.execPath, [GOAL, 'grant', 'x', '.gitlab-ci.yml', '.circleci/config.yml', '--', 'fix', 'the', 'CI', 'workflow'], { cwd: repo, encoding: 'utf8' });
  assert.equal(cited.status, 0, cited.stderr);
  assert.deepEqual(registry(control)[0].grants.at(-1).paths, ['.gitlab-ci.yml', '.circleci/config.yml'], 'the command every refusal names records the grant');
  // A session that took the run over still has what the owner told the first one.
  adopt(repo, 'x', { agent: 'second-session', harness: 'test' });
  assert.match(grant(repo, 'x', ['.github/workflows/'], 'fix the CI workflow'), /granted/);
  ownerSays();
});

test('next lists every guarded file the run branch changed, with its kind and the grant that covers it or none', () => {
  const objective = 'X with the schema migrations for every backend';
  const m = dispatched({ objective, one: '- [ ] a.txt says bye (Red at base)\n', two: '- [ ] b.txt says B (Red at base)\n', claims: 'exclusive: a.txt, top.yaml, db/, Schema/, alembic/, docs/' });
  assert.equal(next(m.control, 'x').guarded_changes, undefined, 'nothing landed yet');
  fillIn(m.repo, m.control, '01');
  const wt = worktreeGet(m.repo, 'x', '01');
  const base = git(wt, 'rev-parse', 'HEAD');
  write(path.join(wt, 'a.txt'), 'bye\n');
  const changed = ['Schema/Migrations/Init.cs', 'alembic/versions/a1.py', 'db/migrate/002.rb', 'db/migrations/001.sql', 'docs/migrations.md', 'top.yaml'];
  for (const f of changed) write(path.join(wt, f), 'x\n');
  git(wt, 'add', '-A');
  git(wt, 'commit', '-qm', 'Refs 01');
  const { log } = runLogged(wt, 'grep -c bye a.txt');
  write(path.join(m.control, 'runs/x/tickets/01.receipt.md'), JSON.stringify({
    ticket: '01', conclusion: 'completed', ticket_base: base, head: git(wt, 'rev-parse', 'HEAD'), changed_files: ['a.txt', ...changed],
    criteria: [{ criterion: 'a.txt says bye (Red at base)', result: 'pass', evidence: 'grep -c bye a.txt exit 0' }],
    validation: [{ command: 'grep -c bye a.txt', exit: 0, summary: '1', log }],
    review: { cited_fixed: 0, leads: [] }, not_validated: [], blockers: [], external_effects: [], worktree_clean: true,
  }));
  commit(m.repo, '[x] 01 receipt', ['runs/x/tickets/01.receipt.md']);
  // A migration lands only under a grant, even inside a folder the ticket claims: the claim is the plan, the grant the authority.
  assert.throws(() => mergeTicket(m.repo, 'x', '01', { check: 'true' }), /changed Schema\/Migrations\/Init\.cs, alembic\/versions\/a1\.py, db\/migrate\/002\.rb, db\/migrations\/001\.sql \(CI or migration\) with no grant, so it does not land/);
  grant(m.repo, 'x', ['Schema/Migrations/', 'alembic/versions/', 'db/migrate/'], 'the schema migrations for every backend');
  grant(m.repo, 'x', ['db/migrations/'], 'schema migrations for every');
  assert.match(mergeTicket(m.repo, 'x', '01', { check: 'true' }).landed, /\.\./);
  const listed = () => next(m.control, 'x').guarded_changes.map((c) => `${c.path} ${c.kind} ${c.grant}`);
  // Read from the run branch, so no Claims line hides one; each framework spells the folder its own way; and a top-level
  // file is listed too (a run promised its owner "every guarded file" and the list left the top-level ones out).
  assert.deepEqual(listed(), ['Schema/Migrations/Init.cs migration objective', 'a.txt top-level none', 'alembic/versions/a1.py migration objective', 'db/migrate/002.rb migration objective', 'db/migrations/001.sql migration objective', 'top.yaml top-level none']);
  assert.equal(next(m.control, 'x').guarded_changes.at(-2).quote, 'schema migrations for every', 'the owner reads the words each grant stands on');
  // The list is the run's own commits: the target merged into the run branch adds nothing to it, and the target
  // fast-forwarded to the run head (local main following each landing) takes nothing from it.
  const target = git(m.repo, 'rev-parse', '--abbrev-ref', 'HEAD');
  write(path.join(m.repo, 'ops/migrations/zz.sql'), 'x\n');
  git(m.repo, 'add', '-A');
  git(m.repo, 'commit', '-qm', 'someone else, on the target');
  git(m.run, 'merge', '-q', '--no-edit', target);
  assert.equal(listed().length, 6, listed().join());
  git(m.repo, 'merge', '-q', '--ff-only', 'goal/x');
  assert.equal(listed().length, 6, 'a target that caught up with the run hides nothing');
});

const started = (pid) => spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } }).stdout.trim();
function setBudgets(repo, control, budgets) {
  const ledger = path.join(control, 'runs/x/ledger.md');
  fs.writeFileSync(ledger, fs.readFileSync(ledger, 'utf8').replace('## NOW\n', `## NOW\n- budgets: ${budgets}\n`));
  commit(repo, '[x] budgets', ['runs/x/ledger.md']);
}

test('commit takes a file whose deletion is already staged, and names a path that is no file', () => {
  const { repo, control } = setup();
  init(repo, 'x', 'X', WHO);
  write(path.join(control, 'runs/x/notes/a.md'), 'a\n');
  commit(repo, '[x] note', ['runs/x/notes/a.md']);
  git(control, 'rm', '-q', 'runs/x/notes/a.md');
  write(path.join(control, 'runs/x/notes/b.md'), 'b\n');
  assert.match(commit(repo, '[x] replace the note', ['runs/x/notes/a.md', 'runs/x/notes/b.md']), /^[0-9a-f]{7,}$/);
  assert.equal(git(control, 'status', '--porcelain'), '');
  assert.equal(git(control, 'ls-files', 'runs/x/notes'), 'runs/x/notes/b.md');
  assert.throws(() => commit(repo, '[x] typo', ['runs/x/notes/c.md']), /runs\/x\/notes\/c\.md is no file in the state folder/);
  write(path.join(control, 'runs/x/reviews/d.md'), 'd\n');
  write(path.join(control, 'runs/x/reviews/e.md'), 'e\n');
  assert.match(commit(repo, '[x] two new files by a pattern', ['runs/x/reviews/*.md']), /^[0-9a-f]{7,}$/);
  assert.equal(git(control, 'status', '--porcelain'), '');
});

test('a ticket worktree with a live goal.mjs run in it is not returned, landed or briefed for a second worker', async () => {
  const { repo, control } = dispatched({ one: '- [ ] a.txt says bye (Red at base)\n', two: '- [ ] b.txt says B (Red at base)\n' });
  fillIn(repo, control, '01');
  const wt = worktreeGet(repo, 'x', '01');
  const live = path.join(git(wt, 'rev-parse', '--absolute-git-dir'), 'goal-live');
  const sleeper = spawn('sleep', ['60'], { stdio: 'ignore' });
  try {
    write(path.join(live, String(sleeper.pid)), started(sleeper.pid));
    assert.throws(() => worktreeReturn(repo, 'x', '01'), /has a live goal\.mjs run or with-lock in it \(pid \d+\)/);
    assert.throws(() => brief(repo, 'x', '01'), /live goal\.mjs run or with-lock in it.*a second worker/);
    assert.throws(() => mergeTicket(repo, 'x', '01', { check: 'true' }), /live goal\.mjs run or with-lock in it/);
    // The process asking is never its own obstacle: `with-lock x -- goal.mjs worktree return` marks the worktree it runs in.
    const self = spawnSync(process.execPath, [GOAL, 'with-lock', 'probe', '--', process.execPath, GOAL, 'worktree', 'return', 'x', '02'], { cwd: worktreeGet(repo, 'x', '02'), encoding: 'utf8' });
    assert.equal(self.status, 0, self.stderr);
  } finally {
    sleeper.kill();
  }
  fs.rmSync(live, { recursive: true, force: true });
  assert.match(worktreeReturn(repo, 'x', '01'), /returned|removed/);
});

test('merge reports a landed ticket as landed when a command started in its worktree during the suite keeps the worktree', () => {
  const { repo, control } = dispatched({ one: '- [ ] a.txt says bye (Red at base)\n', two: '- [ ] b.txt says B (Red at base)\n' });
  fillIn(repo, control, '01');
  const wt = worktreeGet(repo, 'x', '01');
  const base = git(wt, 'rev-parse', 'HEAD');
  write(path.join(wt, 'a.txt'), 'bye\n');
  git(wt, 'commit', '-qam', 'Refs 01');
  const { log } = runLogged(wt, 'grep -c bye a.txt');
  write(path.join(control, 'runs/x/tickets/01.receipt.md'), JSON.stringify({
    ticket: '01', conclusion: 'completed', ticket_base: base, head: git(wt, 'rev-parse', 'HEAD'), changed_files: ['a.txt'],
    criteria: [{ criterion: 'a.txt says bye (Red at base)', result: 'pass', evidence: 'grep -c bye a.txt exit 0' }],
    validation: [{ command: 'grep -c bye a.txt', exit: 0, summary: '1', log }],
    review: { cited_fixed: 0, leads: [] }, not_validated: [], blockers: [], external_effects: [], worktree_clean: true,
  }));
  commit(repo, '[x] 01 receipt', ['runs/x/tickets/01.receipt.md']);
  const live = path.join(git(wt, 'rev-parse', '--absolute-git-dir'), 'goal-live');
  const sleeper = spawn('sleep', ['60'], { stdio: 'ignore' });
  try {
    const landed = mergeTicket(repo, 'x', '01', { check: `mkdir -p '${live}' && printf '%s' '${started(sleeper.pid)}' > '${live}/${sleeper.pid}'` });
    assert.match(landed.landed, /\.\./);
    assert.match(landed.worktree, /^kept: .*live goal\.mjs run or with-lock in it.*goal\.mjs worktree return x 01/);
    assert.match(fs.readFileSync(path.join(control, 'tracker/x/issues/01-a.md'), 'utf8'), /^\*\*Status:\*\* done$/m);
    assert.match(fs.readFileSync(path.join(control, 'runs/x/ledger.md'), 'utf8'), /\[merge\] t01 landed/, 'the landing is on record');
  } finally {
    sleeper.kill();
  }
});

test('take and status keep in-flight tickets within NOW budgets, and frontier names tickets whose blockers have landed', () => {
  const { repo, control } = setup();
  init(repo, 'x', 'X', WHO);
  for (const [n, f] of [['01', 'a'], ['02', 'b'], ['03', 'c'], ['04', 'd']]) seedTicket(repo, control, `${n}-${f}.md`, ticketText('ready-for-agent', `exclusive: ${f}.txt`));
  assert.deepEqual(take(repo, 'x', 0), [], '0 takes nothing');
  setBudgets(repo, control, 'concurrent 2, agents 40, wall-clock 8h');
  assert.deepEqual(take(repo, 'x', 22), ['01', '02'], 'a count past the free slots takes only what the budget allows (22 was once meant as a ticket id)');
  assert.throws(() => setStatus(repo, 'x', '03', 'in-flight'), /no free slot: 2 of concurrent 2 in flight \(01, 02\)/);
  assert.deepEqual(take(repo, 'x', 1), []);
  setStatus(repo, 'x', '01', 'stuck', { reason: 'too big' });
  assert.deepEqual(take(repo, 'x', 5), ['03']);
  setBudgets(repo, control, 'max 2 concurrent tickets, agents 40');
  assert.deepEqual(take(repo, 'x', 5), [], 'the cap is read however the line words it');
  setBudgets(repo, control, 'concurrent tickets: 3');
  assert.deepEqual(take(repo, 'x', 5), ['04']);

  const edge = (status, blockedBy, claims) => `# t\n\n**Status:** ${status}\n**Blocked by:** ${blockedBy}\n**Claims:** ${claims}\n`;
  write(path.join(control, 'tracker/x/issues/05-e.md'), edge('done', 'None', 'exclusive: e.txt'));
  write(path.join(control, 'tracker/x/issues/06-f.md'), edge('blocked: owner Q3', '05', 'exclusive: f.txt'));
  write(path.join(control, 'tracker/x/issues/07-g.md'), edge('blocked', '05, 01', 'exclusive: g.txt'));
  rawCommit(control, '[x] fixture: a landed blocker');
  const gate = frontier(control, 'x');
  assert.deepEqual(gate.releasable, [{ id: '06', reason: 'owner Q3' }], 'every blocker done: flip it, or see why it waits');
  assert.deepEqual(gate.unreachable, [{ id: '07', behind: ['01'] }], 'a stuck blocker never unblocks');
});

test('next lists each in-flight ticket with its last sign, and check warns when the wall-clock budget is spent', () => {
  const { repo, control } = setup();
  init(repo, 'x', 'X', WHO);
  seedTicket(repo, control, '01-a.md', ticketText('ready-for-agent', 'exclusive: a.txt'));
  take(repo, 'x', 1);
  const later = Date.now() + 20 * 60 * 1000;
  const [row] = flightRows(control, 'x', later);
  assert.deepEqual([row.id, row.last_sign, row.idle_min, row.receipt, row.live], ['01', 'a ticket commit', 20, null, false]);
  write(path.join(control, 'runs/x/tickets/01.receipt.md'), `r\n\n${JSON.stringify({ ticket: '01', conclusion: 'partial' })}\n`);
  commit(repo, '[x] 01 receipt', ['runs/x/tickets/01.receipt.md']);
  assert.equal(flightRows(control, 'x', later)[0].receipt, 'partial');

  assert.deepEqual(codes(control, { now: Date.now() + 9 * 3600 * 1000, staleHours: 24, idleMinutes: 9999 }), [], 'no budget, no clock');
  setBudgets(repo, control, 'concurrent 3, wall-clock 8h');
  assert.deepEqual(codes(control, { now: Date.now() + 7 * 3600 * 1000, staleHours: 24, idleMinutes: 9999 }), []);
  const spent = checkRun(control, 'x', { now: Date.now() + 9 * 3600 * 1000, staleHours: 24, idleMinutes: 9999 }).problems;
  assert.deepEqual(spent.map((p) => p.code), ['BUDGET_SPENT']);
  assert.match(spent[0].message, /9\.0h since the run started, past its wall-clock budget of 8h/);
  // The run's own clock is the one not marked per-ticket, and a logged raise replaces the first value.
  setBudgets(repo, control, 'per-ticket wall-clock 2h, wall-clock 8h -> 12h (source: owner)');
  assert.deepEqual(codes(control, { now: Date.now() + 9 * 3600 * 1000, staleHours: 24, idleMinutes: 9999 }), []);
  assert.match(checkRun(control, 'x', { now: Date.now() + 13 * 3600 * 1000, staleHours: 24, idleMinutes: 9999 }).problems[0].message, /budget of 12h/);
});

test('prepare-ticket copies the tier and seam a ticket states, and writes the ticket number once', () => {
  const { repo, control } = setup();
  init(repo, 'x', 'X', WHO);
  worktreeGet(repo, 'x');
  write(path.join(control, 'tracker/x/issues/01-a.md'), '# 01: Say bye\n\n**Tier:** 2\n\n**Seam:** the CLI, through its exit code\n\n**Status:** ready-for-agent\n**Blocked by:** None\n**Claims:** exclusive: a.txt\n\n- [ ] a.txt says bye (Red at base)\n');
  commit(repo, '[x] seed 01', ['tracker/x/issues/01-a.md']);
  seedTicket(repo, control, '02-b.md', ticketText('ready-for-agent', 'exclusive: b.txt', '\n- [ ] b.txt says B (Red at base)\n'));
  take(repo, 'x', 2);
  const stated = fs.readFileSync(prepareTicket(repo, 'x', '01').contract, 'utf8');
  assert.match(stated, /^# Goal: 01 Say bye$/m, 'not "01 01: Say bye"');
  assert.match(stated, /; defensive tier: 2$/m);
  assert.match(stated, /^- Seams: the CLI, through its exit code; no test at an unagreed seam$/m);
  const silent = fs.readFileSync(prepareTicket(repo, 'x', '02').contract, 'utf8');
  assert.match(silent, /defensive tier: <fill: 0–3, from the ticket>/, 'a ticket that states neither leaves both to be filled');
  assert.match(silent, /^- Seams: <fill: /m);
});

test('a worktree of the clone prepare made resolves to that state, and its to-orc runs count as a ticket worker', () => {
  const { repo, control } = setup();
  const clone = path.join(control, 'clone');
  git(control, 'clone', '-q', repo, clone);
  const wt = path.join(tmp('hard-clone-wt-'), 'wt');
  git(clone, 'worktree', 'add', '-q', '-b', 'side', wt);
  process.env.TO_AUTO_HOME = tmp('hard-other-state-');
  assert.equal(controlDir(wt), control, 'the clone belongs to the state that holds it, whatever TO_AUTO_HOME says');
  process.env.TO_AUTO_HOME = control;
  init(repo, 'x', 'X', WHO);
  seedTicket(repo, control, '01-a.md', ticketText('ready-for-agent', 'exclusive: a.txt'));
  take(repo, 'x', 1);
  const info = JSON.parse(fs.readFileSync(path.join(control, 'workspace.json'), 'utf8'));
  write(path.join(control, 'workspace.json'), JSON.stringify({ ...info, cloned: true, workspace: clone }));
  commit(repo, '[state] workspace', ['workspace.json']);
  const later = Date.now() + 45 * 60 * 1000;
  assert.deepEqual(codes(control, { now: later, staleHours: 24 }), ['TICKET_IDLE']);
  const orc = path.join(repo, '.git', 'to-orc', 'x', 't01');
  fs.mkdirSync(orc, { recursive: true });
  const beat = (later - 60 * 1000) / 1000;
  fs.utimesSync(orc, beat, beat);
  assert.deepEqual(codes(control, { now: later, staleHours: 24 }), [], 'to-orc writes under the repo dispatch was given, not the clone');
});

test('a registry slug that is not a slug (..) is never read, so gc cannot delete outside tmp/', () => {
  const { repo, control } = setup();
  init(repo, 'x', 'X', WHO);
  // `..` aims tmp/<slug> at the state folder itself, so even code without this check deletes only this test's sandbox.
  editRegistry(control, (e) => { e.slug = '..'; e.status = 'done'; });
  assert.throws(() => gc(repo, { apply: true }), /not a list of runs with a kebab-case slug/);
  assert.ok(fs.existsSync(control));
});

test('gc re-reads the registry before each removal: a run that started again while gc sized the pool keeps its worktree', () => {
  const { repo, control } = setup();
  init(repo, 'x', 'X', WHO);
  const wt = worktreeGet(repo, 'x');
  editRegistry(control, (e) => { e.status = 'done'; });
  // treehouse status is gc's first slow call; this one resumes the run meanwhile, as a live session would.
  const fake = path.join(tmp('hard-th-'), 'treehouse');
  write(fake, `#!${process.execPath}
const fs = require('node:fs'); const { execFileSync } = require('node:child_process');
const file = ${JSON.stringify(path.join(control, 'runs.json'))};
const was = fs.readFileSync(file, 'utf8');
if (was.includes('"status": "done"')) {
  fs.writeFileSync(file, was.replace('"status": "done"', '"status": "building"'));
  execFileSync('git', ['-C', ${JSON.stringify(control)}, 'commit', '-qam', 'resumed'], { env: { ...process.env, TO_AUTO_WRITER: '1' } });
}
process.stdout.write('[]\\n');
`);
  fs.chmodSync(fake, 0o755);
  process.env.TO_AUTO_TREEHOUSE = fake;
  try {
    const item = gc(repo, { apply: true }).items.find((i) => i.what === 'worktree');
    assert.deepEqual([item.action, item.why], ['keep', 'x is running again']);
  } finally {
    process.env.TO_AUTO_TREEHOUSE = '';
  }
  assert.ok(fs.existsSync(wt), 'the running run keeps its worktree');
});

test('a treehouse slot that is the workspace itself is refused when the workspace is a linked worktree', () => {
  const { repo } = setup();
  const linked = path.join(tmp('hard-linked-'), 'wt');
  git(repo, 'worktree', 'add', '-q', '-b', 'side', linked);
  process.env.TO_AUTO_HOME = tmp('hard-state-');
  assert.equal(prepare(linked).workspace, linked);
  init(linked, 'x', 'X', WHO);
  const fake = path.join(tmp('hard-th-'), 'treehouse');
  write(fake, '#!/bin/sh\n[ "$1" = get ] && echo "$PWD"\nexit 0\n');
  fs.chmodSync(fake, 0o755);
  process.env.TO_AUTO_TREEHOUSE = fake;
  try {
    assert.throws(() => worktreeGet(linked, 'x'), /is an owner checkout/);
  } finally {
    process.env.TO_AUTO_TREEHOUSE = '';
  }
  assert.equal(git(linked, 'rev-parse', '--abbrev-ref', 'HEAD'), 'side');
});

test('a duplicate ticket number shows in next and blocks the move to reviewing; a run with no age is uncheckable, never fresh', () => {
  const { repo, control } = setup();
  init(repo, 'x', 'X', WHO);
  write(path.join(control, 'tracker/x/issues/01-a.md'), ticketText('done', 'exclusive: a.txt'));
  write(path.join(control, 'tracker/x/issues/01-b.md'), ticketText('done', 'exclusive: b.txt'));
  rawCommit(control, '[x] fixture: two tickets numbered 01');
  editRegistry(control, (e) => { e.status = 'building'; });
  assert.match(JSON.stringify(next(control, 'x')), /01 \(01-b\.md: ticket number 01 is also used by 01-a\.md\)/);
  assert.throws(() => setRegistry(repo, 'x', 'reviewing'), /build is not complete: 01-b\.md: ticket number 01 is also used by 01-a\.md; renumber it/);
  const bare = path.join(tmp('hard-bare-'), 'c');
  fs.mkdirSync(bare);
  const runs = registry(control);
  runs.push({ slug: 'y', status: 'building' });
  write(path.join(control, 'runs.json'), `${JSON.stringify(runs, null, 2)}\n`);
  rawCommit(control, 'fixture: a run with no start time');
  assert.throws(() => checkRun(control, 'y'), /y has no start time and no commit of its own/);
});

test('gc keeps the bootstrap worktree and a run whose worktrees.json is unreadable, ignores and bounds gc.log, and names a plane with no workspace.json', () => {
  const { repo, control } = setup();
  init(repo, 'x', 'X', WHO);
  editRegistry(control, (e) => { e.status = 'done'; });
  const boot = path.join(control, 'worktrees', 'bootstrap');
  git(repo, 'worktree', 'add', '-q', '--detach', boot);
  write(path.join(control, 'runs/x/worktrees.json'), '{ not json');
  rawCommit(control, 'fixture: broken records');
  const { items } = gc(repo, { apply: true });
  assert.equal(items.find((i) => i.path === boot)?.why, 'the bootstrap stage removes it');
  assert.ok(fs.existsSync(boot));
  assert.match(items.find((i) => i.what === 'worktrees.json').why, /unreadable/);
  write(path.join(control, 'gc.log'), `${'old line\n'.repeat(1500)}`);
  write(path.join(control, 'tmp/x/f'), 'x');
  gc(repo, { apply: true });
  assert.equal(fs.readFileSync(path.join(control, 'gc.log'), 'utf8').trim().split('\n').length, 1000);
  assert.equal(git(control, 'status', '--porcelain', '--', 'gc.log', '.gitignore'), '', 'gc.log is ignored, the ignore committed');
  const lone = tmp('hard-lone-');
  write(path.join(lone, 'x', '.to-auto'), 'to-auto control plane\n');
  assert.match(gcAll(lone)[0].error, /no workspace\.json/);
});

test('paths resolve to their on-disk case, so a state or slot spelled in another case is the same one', (t) => {
  const plane = path.join(tmp('hard-case-'), 'Plane');
  write(path.join(plane, '.to-auto'), 'to-auto control plane\n');
  const other = plane.replace(/Plane$/, 'plane');
  if (!fs.existsSync(other)) return t.skip('case-sensitive filesystem: another case is another path'); // CI's Linux runner
  assert.equal(stateDir(other), plane);
});

test('a branch-mode run keeps goal/<slug> as its run branch after a later supervise saved a target for the repo', () => {
  const { repo, control } = setup();
  init(repo, 'x', 'X', WHO);
  const run = worktreeGet(repo, 'x');
  write(path.join(run, 'r.txt'), 'run work\n');
  git(run, 'add', 'r.txt');
  git(run, 'commit', '-qm', 'run moves past main'); // so goal/x and main give different fork points
  seedTicket(repo, control, '01-a.md', ticketText('ready-for-agent', 'exclusive: a.txt', '\n- [ ] a.txt says bye (Red at base)\n'));
  take(repo, 'x', 1);
  const { contract, worktree } = prepareTicket(repo, 'x', '01');
  const text = fs.readFileSync(contract, 'utf8').replace(/<fill: [^>]*>/g, 'none');
  const ticket = fs.readFileSync(path.join(control, 'tracker/x/issues/01-a.md'), 'utf8');
  configure({ targetBranch: 'main', targetSaved: true }); // as the CLI loads supervisor.json
  try {
    assert.deepEqual(checkContract({ text, ticketText: ticket, worktree }).problems, []);
    init(repo, 'y', 'Y', { ...WHO, mode: 'branch' });
    assert.deepEqual([registry(control).at(-1).mode, registry(control).at(-1).target], ['branch', 'main'], '--mode branch overrides the saved target');
    assert.throws(() => { configure({ targetBranch: 'main' }); init(repo, 'z', 'Z', { ...WHO, mode: 'branch' }); }, /--target-branch main is supervisor mode, not branch/);
  } finally {
    configure();
  }
});

// Review of 2026-11-09: each case below failed on the scripts as they were.
test('ticket writes: a $ in a reason stays text, a refused commit leaves no edit behind, `none` is no path, a bare migrations folder is guarded', () => {
  const { repo, control, read } = setup();
  init(repo, 'x', 'X', WHO);
  seedTicket(repo, control, '01-a.md', ticketText('blocked', 'exclusive: none'));
  seedTicket(repo, control, '02-b.md', ticketText('ready-for-agent', 'exclusive: none'));
  assert.deepEqual(frontier(control, 'x').conflicts, [], 'two tickets that claim nothing do not overlap');
  setStatus(repo, 'x', '01', 'stuck', { reason: "cost $& and $' more" });
  assert.match(read('tracker/x/issues/01-a.md'), /^\*\*Status:\*\* stuck: cost \$& and \$' more\n\*\*Blocked by:\*\* None$/m);
  for (const dir of ['db/migrations', 'db/migrations/', 'db/migrate/20260101_x.rb', 'Schema/Migrations/Init.cs', 'alembic/versions/a1.py', '.GitHub/workflows/ci.yml']) assert.throws(() => amendClaims(repo, 'x', '02', 'exclusive', [dir], 'schema'), /is guarded/, dir);
  write(path.join(control, 'tracker/x/issues/03-c.md'), ticketText('blocked', 'exclusive: c/').replace('None', 'banana'));
  rawCommit(control, '[x] fixture: a malformed ticket');
  assert.throws(() => setStatus(repo, 'x', '03', 'stuck', { reason: 'x' }), /malformed/);
  assert.equal(git(control, 'status', '--porcelain'), '', 'the refused status edit is not left for the next call to trip on');
});

test('merge reads the diff without rename folding: moving an unclaimed file into a claimed folder does not land', () => {
  const { repo, control } = dispatched({ one: '- [ ] ok/b.txt exists\n', two: '- [ ] b.txt says B (Red at base)\n' });
  fillIn(repo, control, '01');
  amendClaims(repo, 'x', '01', 'exclusive', ['ok/'], 'the file moves here');
  const wt = worktreeGet(repo, 'x', '01');
  const base = git(wt, 'rev-parse', 'HEAD');
  fs.mkdirSync(path.join(wt, 'ok'));
  git(wt, 'mv', 'b.txt', 'ok/b.txt');
  git(wt, 'commit', '-qm', 'Refs 01');
  assert.equal(git(wt, 'diff', '--name-only', `${base}...HEAD`), 'ok/b.txt', 'git folds the rename, hiding the deleted b.txt');
  const { log } = runLogged(wt, 'test -f ok/b.txt');
  const receiptRel = 'runs/x/tickets/01.receipt.md';
  write(path.join(control, receiptRel), JSON.stringify({
    ticket: '01', conclusion: 'completed', ticket_base: base, head: git(wt, 'rev-parse', 'HEAD'), changed_files: ['b.txt', 'ok/b.txt'],
    criteria: [{ criterion: 'ok/b.txt exists', result: 'pass', evidence: 'test -f ok/b.txt exit 0' }],
    validation: [{ command: 'test -f ok/b.txt', exit: 0, summary: '', log }],
    review: { cited_fixed: 0, leads: [] }, not_validated: [], blockers: [], external_effects: [], worktree_clean: true,
  }));
  commit(repo, '[x] 01 receipt', [receiptRel]);
  assert.throws(() => mergeTicket(repo, 'x', '01', { check: 'true' }), /touched b\.txt \(unclaimed\)/);
});

test('merge refuses a run worktree on another branch, and a missing suite before it rebases the ticket', () => {
  const { repo, control, run } = dispatched({ one: '- [ ] a.txt says bye (Red at base)\n', two: '- [ ] b.txt says B (Red at base)\n' });
  fillIn(repo, control, '01');
  const wt = worktreeGet(repo, 'x', '01');
  const base = git(wt, 'rev-parse', 'HEAD');
  write(path.join(wt, 'a.txt'), 'bye\n');
  git(wt, 'commit', '-qam', 'Refs 01');
  const head = git(wt, 'rev-parse', 'HEAD');
  const { log } = runLogged(wt, 'grep -c bye a.txt');
  const receiptRel = 'runs/x/tickets/01.receipt.md';
  write(path.join(control, receiptRel), JSON.stringify({
    ticket: '01', conclusion: 'completed', ticket_base: base, head, changed_files: ['a.txt'],
    criteria: [{ criterion: 'a.txt says bye (Red at base)', result: 'pass', evidence: 'grep -c bye a.txt exit 0' }],
    validation: [{ command: 'grep -c bye a.txt', exit: 0, summary: '1', log }],
    review: { cited_fixed: 0, leads: [] }, not_validated: [], blockers: [], external_effects: [], worktree_clean: true,
  }));
  commit(repo, '[x] 01 receipt', [receiptRel]);
  // The run branch moves, so a merge would rebase the ticket; with no suite to run it must refuse before that.
  write(path.join(run, 'c.txt'), 'c\n');
  git(run, 'add', 'c.txt');
  git(run, 'commit', '-qm', 'another ticket landed');
  assert.throws(() => mergeTicket(repo, 'x', '01'), /no suite to run/);
  assert.equal(git(wt, 'rev-parse', 'HEAD'), head, 'the receipt still names the ticket head');
  git(run, 'switch', '-q', '-c', 'elsewhere');
  assert.throws(() => mergeTicket(repo, 'x', '01', { check: 'true' }), /is on elsewhere, not goal\/x/);
});

test('gc keeps every unrecorded worktree while a run\'s worktrees.json is unreadable: one of them may be that run\'s live one', () => {
  const { repo, control } = setup();
  init(repo, 'x', 'X', WHO);
  const live = worktreeGet(repo, 'x');
  write(path.join(control, 'runs/x/worktrees.json'), '{ not json');
  rawCommit(control, 'fixture: broken records');
  const { items } = gc(repo, { apply: true });
  assert.ok(fs.existsSync(live), 'the live run worktree survives the sweep');
  assert.match(items.find((i) => i.path === live)?.why ?? '', /worktrees\.json is unreadable/);
});

test('worktree get cuts the worktree again after its folder was deleted by hand', () => {
  const { repo } = setup();
  init(repo, 'x', 'X', WHO);
  const first = worktreeGet(repo, 'x');
  fs.rmSync(first, { recursive: true, force: true });
  assert.ok(fs.existsSync(worktreeGet(repo, 'x')), 'never a record that points at a missing folder');
});

test('entry checks: a multi-line objective, an agent id keep-going would ignore, a slug that leaves runs/, a named verdict head, a prose check: line', () => {
  const { repo, control } = setup();
  assert.throws(() => init(repo, 'x', 'X', { agent: 'sess 1', harness: 'h' }), /--agent is a session id/);
  init(repo, 'x', 'X\n\n## NOW\n- stage: 7 build', WHO);
  assert.equal(registry(control)[0].objective, 'X ## NOW - stage: 7 build', 'a multi-paragraph objective is folded to one line');
  assert.equal(next(control, 'x').blocked, undefined, 'and plants no NOW section the run would read as its state');
  assert.throws(() => adopt(repo, 'x', { agent: 'sess 1', harness: 'h' }), /--agent is a session id/);
  assert.throws(() => land(repo, '../../outside'), /bad slug/);
  assert.equal(fs.existsSync(path.join(control, '..', 'outside')), false);
  write(path.join(repo, 'AGENTS.md'), 'Before a commit run the following check:\n- `npm test`\n');
  assert.notEqual(discoverCheck(repo, '').command, '- `npm test`');
  const plain = tmp('hard-plain-');
  assert.throws(() => preflight(plain), /to-auto cannot start:\n- .* is not a git repository/);
});

test('verdict refuses a review whose head is a branch name: it resolves to the tip whatever the reviewer read', () => {
  const { repo, review } = reviewing();
  review('review.md', { verdict: 'ship', head: 'goal/x', open: [] });
  assert.throws(() => verdict(repo, 'x'), /review\.md read goal\/x, but goal\/x is at/);
});

test('run -- keeps a later argument one word: the first is the shell command as written', () => {
  const { repo } = setup();
  const run = (...words) => spawnSync(process.execPath, [GOAL, 'run', '--', ...words], { cwd: repo, encoding: 'utf8' });
  assert.match(run('printf', '%s|', 'a b', "it's", 'c').stdout, /^a b\|it's\|c\|log:/m);
  assert.match(run('printf "%s|" x y').stdout, /^x\|y\|log:/m, 'one argument is still a whole shell command');
  assert.match(run('printf "%s|"', 'x', 'y').stdout, /^x\|y\|log:/m, 'a quoted command followed by plain words runs as before');
});

test('a treehouse return that fails puts the slot back on its branch, since its record stays active', () => {
  const { repo } = setup();
  init(repo, 'x', 'X', WHO);
  const slot = path.join(tmp('hard-slot-'), 'wt');
  const fake = path.join(tmp('hard-th-'), 'treehouse');
  write(fake, `#!/bin/sh\ncase "$1" in\n  get) git worktree add -q --detach '${slot}' HEAD >&2 && echo '${slot}' ;;\n  status) echo '[]' ;;\n  *) echo 'pool is locked' >&2; exit 1 ;;\nesac\n`);
  fs.chmodSync(fake, 0o755);
  process.env.TO_AUTO_TREEHOUSE = fake;
  try {
    worktreeGet(repo, 'x');
    const branch = git(slot, 'rev-parse', '--abbrev-ref', 'HEAD');
    assert.notEqual(branch, 'HEAD');
    assert.throws(() => worktreeReturn(repo, 'x'), /treehouse return .* failed \(exit 1\): pool is locked/);
    assert.equal(git(slot, 'rev-parse', '--abbrev-ref', 'HEAD'), branch);
  } finally {
    process.env.TO_AUTO_TREEHOUSE = '';
  }
});

test('the pre-commit hook is written under a temp name of its own: a pre-commit.new another copy left never blocks it', () => {
  const { repo, control } = setup();
  const hooks = path.join(control, '.git', 'hooks');
  fs.rmSync(path.join(hooks, 'pre-commit'));
  fs.mkdirSync(path.join(hooks, 'pre-commit.new'));
  init(repo, 'x', 'X', WHO);
  assert.match(fs.readFileSync(path.join(hooks, 'pre-commit'), 'utf8'), /guard-staged/);
  assert.deepEqual(fs.readdirSync(hooks).filter((f) => /^pre-commit\.\d+\.new$/.test(f)), []);
});

test('a control plane whose first commit fails is not marked initialized: the next call makes that commit', () => {
  const repo = tmp('hard-repo-');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 't@t');
  git(repo, 'config', 'user.name', 't');
  write(path.join(repo, 'a.txt'), 'a\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'init');
  configure();
  const control = process.env.TO_AUTO_HOME = tmp('hard-state-');
  const hooks = tmp('hard-hooks-');
  write(path.join(hooks, 'pre-commit'), '#!/bin/sh\necho "hook says no" >&2\nexit 1\n');
  fs.chmodSync(path.join(hooks, 'pre-commit'), 0o755);
  Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: hooks });
  try {
    assert.throws(() => ensureControl(repo), /hook says no/);
  } finally {
    for (const k of ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0']) delete process.env[k];
  }
  assert.equal(fs.existsSync(path.join(control, '.to-auto')), false, 'no marker without the commit');
  ensureControl(repo);
  assert.equal(git(control, 'log', '--format=%s'), 'Init to-auto control plane');
});

test('cleanup removes a control plane that holds a read-only folder', () => {
  const { repo, control } = setup();
  const venv = path.join(control, 'cache', 'venv');
  write(path.join(venv, 'lib', 'x.py'), 'x\n');
  fs.chmodSync(path.join(venv, 'lib'), 0o500);
  fs.chmodSync(venv, 0o500);
  try {
    assert.match(cleanup(repo), /^removed /);
  } finally {
    if (fs.existsSync(venv)) for (const d of [venv, path.join(venv, 'lib')]) fs.chmodSync(d, 0o700);
  }
  assert.equal(fs.existsSync(control), false);
});

test('a receipt lists a renamed file under both names: the checker reads the diff without rename folding', () => {
  const { repo } = setup();
  const base = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'mv', 'b.txt', 'c.txt');
  git(repo, 'commit', '-qm', 'rename');
  const head = git(repo, 'rev-parse', 'HEAD');
  const about = (changed_files) => checkReceipt({ text: JSON.stringify({ ticket: '01', conclusion: 'partial', ticket_base: base, head, changed_files }), worktree: repo, base }).problems.filter((p) => /changed_files/.test(p));
  assert.match(String(about(['c.txt'])[0]), /differ from git diff --name-only --no-renames/);
  assert.deepEqual(about(['b.txt', 'c.txt']), []);
});

test("a line under todo.md's Tickets heading is never read as a stage line: ticket 10 is not stage 10", () => {
  const todo = (ten, ticket) => `# to-auto todo: x\n\n## Stages\n- [x] 9 hand back\n- [${ten}] 10 retro\n\n## Tickets (stage 7)\n${ticket}\n`;
  assert.equal(parseTodo(todo('x', '- [ ] 10: web screens: the page reads the phase')).get('10'), true);
  assert.equal(parseTodo(todo(' ', '- [x] 10 web screens')).get('10'), false);
  assert.equal(parseTodo(todo('x', '| 10 | web screens | none | done | removed | 1a2b3c4 |')).get('9'), true);
  assert.equal(parseTodo('- [x] 10 retro\n').size, 0, 'a file without the Stages heading has no stage lines');
  // Through the commit guard: ticking the ticket line by hand is no stage tick, and `next` still reads the stages.
  const { repo, control } = setup();
  init(repo, 'x', 'X', WHO);
  const file = path.join(control, 'runs/x/todo.md');
  fs.appendFileSync(file, '- [ ] 10: web screens\n');
  commit(repo, '[x] ticket list', ['runs/x/todo.md']);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('- [ ] 10: web', '- [x] 10: web'));
  commit(repo, '[x] ticket 10 landed', ['runs/x/todo.md']);
  assert.equal(next(repo, 'x').stage, '00');
});

test('next lists every bugs.md entry closed as not a bug, so the owner reads each dismissal at hand-back', () => {
  // The shape of an entry a run relabelled to get past the tick of stage 7: routed to the owner, then closed on the orchestrator's word.
  const text = [
    '## t18-2 a stale value can still reach a client through a two-read race (not a t18 regression)',
    '- Route: B2 / owner (D4).',
    '- Status: not a bug: the page reads the record and its latest change in two calls, so one response can briefly carry a stale value.',
    '',
    '## o-1 typo',
    '- fixed @ 1234567',
    '',
    '## o-2 stale cache',
    '- Status: Not a product bug, already resolved upstream',
    '',
    '## o-3 flaky suite',
    '- ticket 07',
    '',
  ].join('\n');
  const titles = ['## t18-2 a stale value can still reach a client through a two-read race (not a t18 regression)', '## o-2 stale cache'];
  assert.deepEqual(dismissedBugs(text).map((d) => d.entry), titles, 'an action word beside the label hides nothing');
  assert.match(dismissedBugs(text)[0].reason, /^- Status: not a bug: the page reads the record/);
  assert.deepEqual(unresolvedBugs(text), [], 'the label still closes the entry for a tick: the list is a record, not a gate');
  const { repo, control } = setup();
  init(repo, 'x', 'X', WHO);
  assert.equal(next(control, 'x').dismissed_bugs, undefined, 'no entry, no key');
  fs.appendFileSync(path.join(control, 'runs/x/bugs.md'), text);
  commit(repo, '[x] bugs', ['runs/x/bugs.md']);
  assert.deepEqual(next(control, 'x').dismissed_bugs.map((d) => d.entry), titles);
});
