#!/usr/bin/env node
// The mechanical half of a /to-auto run: everything that is a rule over files, so
// no agent re-derives it from prose.
//
//   node scripts/goal.mjs control                         create the control plane in the state folder if missing
//   node scripts/goal.mjs slug <objective> [--new]        the run slug; --new picks a free -2, -3 … for a deliberate re-run
//   node scripts/goal.mjs init <slug> <objective> --agent <id> --harness <name> [--mode branch|supervisor|pr]
//                                                          register the run (hand-back mode, target branch, scripts pin) and create runs/<slug>/; commit
//   node scripts/goal.mjs next <slug>                     where the run resumes (JSON, with mode, target, warnings); blocked when NOW or todo.md is ahead of the registry
//   node scripts/goal.mjs grant <slug> <path|push:<remote>|pr>... -- <owner words>
//                                                          record which of the owner's own words authorize a guarded path, a push or a PR (checked against what they wrote)
//   node scripts/goal.mjs pin <slug>                      accept the scripts as they are now for a run that pinned older ones (SCRIPTS_MOVED)
//   node scripts/goal.mjs check <slug> | check --all [--state-root <dir>] [--stale-hours <n>] [--idle-minutes <n>]
//   node scripts/goal.mjs keep-going --agent <id>   (Stop hook / pi extension: must this session continue its run?)
//                                                          read-only: NOW ahead of the registry, malformed NOW, todo.md behind or ahead of it, registry stale,
//                                                          scripts moved, target diverged, an in-flight ticket idle, a status line in a flight record (exit 1 on any)
//   node scripts/goal.mjs worktree get|return <slug> [NN] | worktree status <slug>
//                                                          the run's (or ticket NN's) worktree: treehouse lease (cut under <state>/worktrees/pool) when on PATH, else git under <state>/worktrees;
//                                                          refused under any ancestor .gitignore/.ignore with a `*` line (gitignore-aware linters scan nothing there)
//   node scripts/goal.mjs gc [--delete-clean [--slots]] [--stale-hours <n>] [--all [--state-root <dir>]]
//                                                          disk finished and stale runs no longer need: their worktrees, free pool slots, tmp/<slug>; report-only by default
//   node scripts/goal.mjs stop <slug> <reason>            halt the run: write runs/<slug>/STOP and set the registry status
//   node scripts/goal.mjs resume <slug>                   undo a stop once its cause is fixed
//   node scripts/goal.mjs adopt <slug> --agent <id> --harness <name>   a new session takes over the run (LEDGER.md re-entry)
//   node scripts/goal.mjs event <slug> <stage> <text>     append `- HH:MM [stage] text` (local clock) to the ledger and commit
//   node scripts/goal.mjs tick <slug> <stage> [--skipped <reason>]
//                                                          finish the first unticked stage: tick todo.md, set NOW's stage line, step the registry
//                                                          to the status the next stage needs (gated), one commit; the only forward registry move
//   node scripts/goal.mjs registry <slug> dry-run         label a finished --dry-run run and commit
//   node scripts/goal.mjs frontier <feature>              ticket grammar, frontier, claim overlaps (JSON)
//   node scripts/goal.mjs take <feature> <n>              atomically flip up to <n> frontier tickets (n = free slots) to in-flight (JSON ids)
//   node scripts/goal.mjs status <feature> <id> <status> [--landed <sha>] [-- <reason>]
//                                                          move one ticket along TICKET_MOVES and commit; done needs --landed, stuck and needs-human a reason
//   node scripts/goal.mjs claims <ticket.md> <path>...    touched paths outside the ticket's claims (JSON)
//   node scripts/goal.mjs claim <feature> <id> <exclusive|shared-regenerate> <path>... -- <why>
//                                                          widen a ticket's claims after a claims breach: ticket, contract, ledger, one commit (JSON)
//   node scripts/goal.mjs prepare-ticket <feature> <id>   an in-flight ticket's worktree and contract draft: every file-decided field filled, judgment fields <fill: …>
//   node scripts/goal.mjs brief <feature> <id>            assemble the implementer brief from the committed contract and the docs, to <state>/tmp/<feature>/<NN>.brief.md
//   node scripts/goal.mjs contract <NN.goal.md> --worktree <wt> --ticket <ticket.md>
//                                                          check a contract before every dispatch: base = where the ticket branch left the run branch, Claims and criteria verbatim,
//                                                          no <fill: …> left, each grep criterion run at the base (JSON)
//   node scripts/goal.mjs merge <feature> <id> [--check <command>]
//                                                          land a ticket: receipt and claims checks, rebase, ff-merge, suite on the result, done --landed, worktree returned (JSON)
//   node scripts/goal.mjs verdict <slug>                  write final-verdict.json from the committed review.md / verify.md (stage 8) (JSON)
//   node scripts/goal.mjs handback <slug>                 write runs/<slug>/handback.md from the run's state (stage 9); the tick of 9 needs it current
//   node scripts/goal.mjs dispatch <feature> <id> --worktree <wt> -- <orc-dispatch args...>
//                                                          check the contract, then run to-orc's dispatcher in the ticket's own run directory
//   node scripts/goal.mjs waive <feature> <id> <criterion number> [--carried-to <id>] -- <why>
//                                                          release a criterion the committed receipt shows unmet and proven wrong: ticket, ledger, one commit (JSON)
//   node scripts/goal.mjs probe <feature> [id]            run each undispatched ticket's grep criteria on the run head, before any take (stage 6b) (JSON)
//   node scripts/goal.mjs run [--at <commit>] [--mutation <patch file>] [--script <file>] -- <command>
//                                                          run a validation command in cwd and keep its output as a hashed log a receipt cites; --at runs it at an
//                                                          earlier commit of the branch, --mutation with a patch applied, --script keeps a proof script's text in the log
//   node scripts/goal.mjs receipt <file> --worktree <wt> --base <sha> --ticket <ticket.md>
//                                                          check an implementer's receipt against git and the ticket (JSON)
//   node scripts/goal.mjs with-lock <name> -- <cmd...>    run one command holding a control-plane lock
//   node scripts/goal.mjs commit -m <msg> <file>...       stage exactly <file>s in the control plane and commit, under the control lock
//   node scripts/goal.mjs preflight | prepare | supervise | land [slug] | cleanup
//   node scripts/goal.mjs check-command [--objective <text>] | compact <slug> | helper start <slug> <role> <id> [--brief <file|->] | helper return <slug> <id> [--model <model>] [--final <file|->] | root
//
// Global flags, before the command: --repo, --state-dir, --allow (repeatable), --base, --target-branch, --status-file, --no-remote, --worker-model.
// Every command takes --repo <path> (default: cwd); any worktree of the repo works.
// Exit 0 = ok, 1 = the answer is "no" (claims breach, malformed tickets, a refused take, claim, contract, a refused receipt, stopped), 2 = usage, 3 = runtime error.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// The scripts a run executes from ROOT. `init` pins their bytes, so an edit to this checkout mid-run is seen, not absorbed.
const PINNED = ['scripts/goal.mjs', 'scripts/to-auto-guard.mjs', 'scripts/receipt-lint.mjs', 'scripts/matt.mjs', 'to-orc/scripts/orc-dispatch.mjs'];

/** `{ sha256, commit }`: a hash over the pinned scripts' bytes (uncommitted edits count) and ROOT's HEAD, for the message. */
export function scriptsPin(root = ROOT) {
  const hash = createHash('sha256');
  for (const rel of PINNED) {
    const file = path.join(root, rel);
    hash.update(`${rel}\0`).update(fs.existsSync(file) ? fs.readFileSync(file) : '').update('\0');
  }
  const head = spawnSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  return { sha256: hash.digest('hex'), commit: head.status === 0 ? head.stdout.trim() : null };
}

// Stage order is the pipeline. `artifact` is a file in runs/<slug>/ that must exist
// for a ticked stage to count as done: the files outrank the checkbox.
export const STAGES = [
  { id: '00', name: 'wiring and ask-matt', phase: 'BOOTSTRAP.md' },
  { id: '0', name: 'register', phase: 'BOOTSTRAP.md', artifact: 'ledger.md' },
  { id: '0a', name: 'cache kun', phase: 'BOOTSTRAP.md' },
  { id: '0b', name: 'setup', phase: 'BOOTSTRAP.md' },
  { id: '0c', name: 'isolate', phase: 'BOOTSTRAP.md' },
  { id: '0d', name: 'environment contract', phase: 'BOOTSTRAP.md' },
  { id: '1', name: 'route', phase: 'PLAN.md', artifact: 'findings.md' },
  { id: '2', name: 'on-ramp', phase: 'PLAN.md' },
  { id: '3', name: 'research', phase: 'PLAN.md' },
  { id: '4', name: 'grill', phase: 'PLAN.md' },
  { id: '4b', name: 'challenge', phase: 'PLAN.md' },
  { id: '5', name: 'spec', phase: 'PLAN.md', artifact: 'spec.md' },
  { id: '5b', name: 'reconcile', phase: 'PLAN.md' },
  { id: '6', name: 'tickets', phase: 'PLAN.md' },
  { id: '6b', name: 'claims gate', phase: 'PLAN.md' },
  { id: '7', name: 'build', phase: 'BUILD.md' },
  { id: '8', name: 'review', phase: 'CLOSE.md', artifact: 'final-verdict.json' },
  { id: '9', name: 'hand back', phase: 'CLOSE.md' },
  { id: '10', name: 'retro', phase: 'CLOSE.md', artifact: 'retro.md' },
];

// The only ticket moves. `goal.mjs status` is the one writer of a Status line, so this table is the whole lifecycle:
// a dispatched ticket leaves in-flight only done (receipt and landing proven), stuck or needs-human (with a reason),
// and a stuck ticket re-enters as ready-for-agent after its re-plan, which makes the next dispatch a fresh baseline.
// in-flight → ready-for-agent is the un-dispatch: only for a ticket no worker has touched (`untouched`), with its reason.
export const TICKET_MOVES = {
  blocked: ['ready-for-agent', 'stuck'],
  'ready-for-agent': ['in-flight', 'blocked', 'stuck'],
  'in-flight': ['done', 'stuck', 'needs-human', 'ready-for-agent'],
  'needs-human': ['in-flight', 'stuck'],
  stuck: ['ready-for-agent', 'blocked'],
  done: [],
};
const STATUSES = new Set(Object.keys(TICKET_MOVES));
const NEEDS_REASON = new Set(['stuck', 'needs-human']);
const MAY_HAVE_REASON = new Set(['stuck', 'needs-human', 'blocked']);
// A dispatched ticket never gains, loses or rewords a criterion; new work goes to a new ticket or NOW leads:.
const FROZEN = new Set(['in-flight', 'needs-human', 'done']);
// A fix ticket of a fix ticket is the last generation (BUILD.md step 6): no review→fix chain runs deeper than three tickets.
export const MAX_REVIEW_DEPTH = 2;
// The review→fix budget (BUILD.md step 6): a run creates at most one fix ticket per planned ticket, and at least this many.
export const MIN_FIX_BUDGET = 2;
// Stage 8 is one review and one re-verification (CLOSE.md step 8): a third verify.md means the fix loop did not converge.
export const MAX_VERIFY_ROUNDS = 2;
// How a run hands back (CLOSE.md stage 9): its own branch, commits on --target-branch, or a pull request.
export const MODES = ['branch', 'supervisor', 'pr'];
// An in-flight ticket with no worker sign (branch commit, heartbeat, to-orc status, ticket commit, `run` or `with-lock` in its worktree) for this long is orphaned.
const TICKET_IDLE_MINUTES = 30;
// How long one `goal.mjs run` or `with-lock` may vouch for its ticket: longer than any suite here, shorter than a night.
const LIVE_MARK_HOURS = 2;
// gc returns the worktrees of a run with no goal.mjs commit for this long, as it does for a finished run's.
const STALE_GC_HOURS = 72;
// A generated implementer brief past this size means the docs it is assembled from grew past their budget.
export const MAX_BRIEF_BYTES = 40 * 1024;
// Runs move one step forward along this order; `stopped` and `dry-run` are reachable from anywhere, and only `resume` leaves `stopped`.
export const RUN_ORDER = ['bootstrapping', 'planning', 'specced', 'ticketed', 'building', 'reviewing', 'done'];
// `**Capability:** <tier>/<intensity>`: what the implementer needs, not a model name. Absent = the default.
const CAPABILITY = /^(lightweight|standard|advanced)\/(low|medium|high)$/;
const DEFAULT_CAPABILITY = 'standard/medium';
const STATUS_LINE = /^\*\*Status:\*\* ([a-z-]+)(?::[ \t]*([^\n]*?))?[ \t]*$/m;
const FROM_REVIEW_LINE = /^\*\*From review:\*\* (.+)$/m;

/** Ticket numbers compare by value: `1`, `01`, and `001` are one ticket. */
function ticketId(raw) {
  return /^\d+$/.test(raw) ? String(Number(raw)).padStart(2, '0') : null;
}

function ticketFiles(issues) {
  const files = new Map();
  const duplicates = [];
  for (const file of fs.readdirSync(issues).filter((f) => f.endsWith('.md')).sort()) {
    const id = ticketId(file.match(/^(\d+)/)?.[1] ?? '');
    if (!id) continue;
    if (files.has(id)) duplicates.push({ id, file: path.join(issues, file), problems: [`ticket number ${id} is also used by ${path.basename(files.get(id))}`] });
    else files.set(id, path.join(issues, file));
  }
  return { files, duplicates };
}
const STALE_LOCK_MS = 10 * 60 * 1000;
const LOCK_WAIT_MS = 120 * 1000;
const GUARD_STALE_MS = 60 * 1000;

class UsageError extends Error {}
/** The answer is "no" (a gate refused): exit 1, like a claims breach. */
class Refusal extends Error {}

// Flags for this process. `--state-dir` wins over `TO_AUTO_HOME`, which wins over the default.
const runtimeDefault = () => ({ stateDir: null, allow: [], noRemote: false, base: null, targetBranch: null, statusFile: null });
let runtime = runtimeDefault();

export function configure(opts = {}) {
  runtime = { ...runtimeDefault(), ...opts, allow: opts.allow ?? [] };
  return runtime;
}

export function repoId(repo) {
  const common = fs.realpathSync.native(execFileSync('git', ['-C', repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim());
  return createHash('sha256').update(common).digest('hex').slice(0, 16);
}

function hasMarker(dir) {
  return fs.existsSync(path.join(dir, '.to-auto'));
}

/** The state folder: `--state-dir`, else `TO_AUTO_HOME`, else `~/.local/state/to-auto/<repo-id>`. */
export function stateDir(repo) {
  const resolved = path.resolve(repo);
  if (hasMarker(resolved)) return fs.realpathSync.native(resolved);
  // A worktree of the clone `prepare` made (<state>/clone) belongs to that state, whatever the flags say: its logs and
  // receipts are checked against the control plane that made it.
  const common = spawnSync('git', ['-C', resolved, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' });
  const clone = common.status === 0 ? canon(common.stdout.trim()) : '';
  if (clone.endsWith(`${path.sep}clone${path.sep}.git`) && hasMarker(path.dirname(path.dirname(clone)))) return path.dirname(path.dirname(clone));
  if (runtime.stateDir) return path.resolve(runtime.stateDir);
  if (process.env.TO_AUTO_HOME) return path.resolve(process.env.TO_AUTO_HOME);
  return path.join(os.homedir(), '.local', 'state', 'to-auto', repoId(repo));
}

export function controlDir(repo) {
  return stateDir(repo);
}

function assertStateOutside(repo, dir) {
  if (hasMarker(path.resolve(repo))) return;
  let top;
  try {
    top = fs.realpathSync.native(git(repo, ['rev-parse', '--show-toplevel']));
  } catch {
    return;
  }
  const real = canon(dir);
  if (real === top || real.startsWith(top + path.sep)) {
    throw new Error(`state directory ${dir} is inside the repo ${top}; pass --state-dir or set TO_AUTO_HOME to a path outside it`);
  }
}

/** The control plane, a private git repo in the state folder, never a branch of the user repo. */
function requireControl(repo) {
  const control = controlDir(repo);
  if (!hasMarker(control)) throw new Error(`no control plane at ${control}; run \`goal.mjs control\` first`);
  let controlCommon;
  try {
    controlCommon = fs.realpathSync.native(git(control, ['rev-parse', '--path-format=absolute', '--git-common-dir']));
  } catch {
    throw new Error(`no control plane at ${control}; run \`goal.mjs control\` first`);
  }
  const controlReal = fs.realpathSync.native(control);
  if (controlCommon !== path.join(controlReal, '.git') && !controlCommon.startsWith(controlReal + path.sep)) {
    throw new Error(`control plane at ${control} is not its own git repo`);
  }
  try {
    const userCommon = fs.realpathSync.native(git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']));
    const repoReal = fs.realpathSync.native(repo);
    // Running from inside the control plane (a helper in runs/<slug>/) shares its git dir by being part of it.
    if (userCommon === controlCommon && repoReal !== controlReal && !repoReal.startsWith(controlReal + path.sep)) {
      throw new Error('control plane must not share the user repo\'s git dir');
    }
  } catch (error) {
    if (error.message.includes('must not share') || error.message.includes('not its own')) throw error;
  }
  installCommitHook(controlCommon);
  return control;
}

const shq = (s) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * The control plane's pre-commit hook runs `guard-staged`, so a raw `git commit` meets the same ticket and stage guards as
 * `goal.mjs commit`; goal.mjs's own commits set TO_AUTO_WRITER and skip it. Rewritten when goal.mjs moves.
 */
function installCommitHook(gitDir) {
  const hook = path.join(gitDir, 'hooks', 'pre-commit');
  const goal = shq(fileURLToPath(import.meta.url));
  const text = `#!/bin/sh\n# to-auto: a raw commit meets the guards goal.mjs commit applies.\n[ -n "$TO_AUTO_WRITER" ] && exit 0\n[ -f ${goal} ] || { echo 'to-auto: '${goal}' is gone; any goal.mjs command reinstalls this hook' >&2; exit 1; }\nexec "$(command -v node || echo ${shq(process.execPath)})" ${goal} guard-staged\n`;
  try {
    if (fs.readFileSync(hook, 'utf8') === text) return;
  } catch { /* not installed yet */ }
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  // A temp name of its own: two goal.mjs copies installing at once shared `pre-commit.new`, and the slower rename threw ENOENT.
  const fresh = `${hook}.${process.pid}.new`;
  fs.writeFileSync(fresh, text, { mode: 0o755 });
  fs.renameSync(fresh, hook);
}

/** The pre-commit check: every staged control-plane file must pass the guards `goal.mjs commit` applies with no owner. */
export function guardStaged(repo) {
  const control = requireControl(repo);
  const staged = git(control, ['diff', '--cached', '--name-only', '--no-renames']).split('\n').filter(Boolean);
  if (!staged.length) return;
  // ponytail: the guards read the working tree, so a file staged in part is refused rather than checked blob by blob.
  const partial = git(control, ['diff', '--name-only', '--', ...staged]);
  if (partial) throw new Refusal(`${partial.split('\n').join(', ')} staged in part; stage the whole file or use goal.mjs commit`);
  for (const f of staged) {
    ticketGuard(control, f, null);
    stageGuard(control, f, null);
  }
}

function gitIdentity(repo) {
  const read = (key) => spawnSync('git', ['-C', repo, 'config', key], { encoding: 'utf8' }).stdout.trim();
  return { name: read('user.name') || 'to-auto', email: read('user.email') || 'to-auto@localhost' };
}

// gc.log is a local sweep log, not run state: ignored, and trimmed to its newest GC_LOG_LINES lines.
const CONTROL_IGNORES = ['locks/', 'clone/', 'worktrees/', 'return.bundle', 'gc.log'];
const GC_LOG_LINES = 1000;

export function ensureControl(repo) {
  const control = controlDir(repo);
  assertStateOutside(repo, control);
  return withLock(repo, 'control', () => {
    if (hasMarker(control)) return requireControl(repo);
    fs.mkdirSync(control, { recursive: true });
    execFileSync('git', ['init', '-q', control], { stdio: ['ignore', 'pipe', 'pipe'] });
    const id = gitIdentity(repo);
    git(control, ['config', 'user.name', id.name]);
    git(control, ['config', 'user.email', id.email]);
    fs.writeFileSync(path.join(control, '.gitignore'), CONTROL_IGNORES.map((l) => `${l}\n`).join(''));
    fs.writeFileSync(path.join(control, '.to-auto'), `to-auto control plane\nrepo-id: ${repoId(repo)}\n`);
    try {
      git(control, ['add', '--', '.gitignore', '.to-auto']);
      git(control, ['commit', '-q', '-m', 'Init to-auto control plane']);
    } catch (error) {
      // The marker means "initialized": left behind, the next call would skip this commit for good.
      fs.rmSync(path.join(control, '.to-auto'), { force: true });
      throw error;
    }
    return requireControl(repo);
  });
}

/** Lower-case, non-alphanumerics to `-`, collapsed, at most 40 chars. `fresh` skips slugs already used. */
export function slugFor(repo, objective, { fresh = false } = {}) {
  const base = objective.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  if (!base) throw new Error('objective has no letters or digits to make a slug from');
  if (!fresh) return base;
  const used = new Set(readRegistry(controlDir(repo)).map((r) => r.slug));
  if (!used.has(base)) return base;
  for (let n = 2; ; n += 1) if (!used.has(`${base.slice(0, 37)}-${n}`)) return `${base.slice(0, 37)}-${n}`;
}

function readRegistry(control) {
  const file = path.join(control, 'runs.json');
  if (!fs.existsSync(file)) return [];
  let runs;
  try {
    runs = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new Error(`${file} is not valid JSON; repair it from \`git -C ${control} log -p -- runs.json\``);
  }
  // A slug names folders (runs/<slug>, tmp/<slug>) that gc deletes, so one that is not a slug (`../..`) is never read as one.
  if (!Array.isArray(runs) || !runs.every((r) => SLUG.test(r?.slug ?? '') && typeof r.status === 'string')) {
    throw new Error(`${file} is not a list of runs with a kebab-case slug and a status; repair it from \`git -C ${control} log -p -- runs.json\``);
  }
  return runs;
}

const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** A slug names a folder under runs/, so it is checked before any path is built from it. */
function assertSlug(slug) {
  if (!SLUG.test(slug ?? '')) throw new UsageError(`bad slug: ${slug} (kebab-case, at most 40 chars)`);
}

export function setRegistry(repo, slug, status, { restoring = false } = {}) {
  if (![...RUN_ORDER, 'stopped', 'dry-run'].includes(status)) throw new UsageError(`unknown run status ${status} (${RUN_ORDER.join(' → ')}, or stopped, or dry-run)`);
  const control = requireControl(repo);
  return withLock(repo, 'registry', () => {
    const runs = readRegistry(control);
    const entry = runs.find((r) => r.slug === slug);
    if (!entry) throw new Error(`no run ${slug} in runs.json`);
    if (entry.status === status) return 'nothing to commit';
    refuseUncommittedStageEdits(control, ['runs.json']);
    if (entry.status === 'stopped' && !restoring) throw new Refusal(`${slug} is stopped; \`goal.mjs resume ${slug}\` restores the status the stop replaced`);
    const refused = (!restoring && !['stopped', 'dry-run'].includes(status) && stepRefusal(slug, entry.status, status)) || statusGate(repo, control, slug, status, { restoring });
    if (refused) throw new Refusal(refused);
    if (status === 'stopped') entry.stoppedFrom = entry.status;
    if (status !== 'stopped') delete entry.stoppedFrom;
    entry.status = status;
    return writeAndCommit(repo, control, `[${slug}] status ${status}`, { 'runs.json': `${JSON.stringify(runs, null, 2)}\n` }, { owner: 'registry' });
  });
}

/** Why `from` → `status` is not one forward RUN_ORDER step, or null. */
function stepRefusal(slug, from, status) {
  const step = RUN_ORDER.includes(from) && RUN_ORDER.indexOf(status) === RUN_ORDER.indexOf(from) + 1;
  return step ? null : `${slug} cannot go from ${from} to ${status}: a run moves one step along ${RUN_ORDER.join(' → ')}`;
}

/** What `status` stands on that is missing (a resumed run skips the step artifacts, never the build and verdict gates), or null. Read-only. */
function statusGate(repo, control, slug, status, { restoring = false } = {}) {
  const missing = !restoring && stepEvidence(control, slug, status);
  if (missing) return `${slug} cannot be ${status} yet: ${missing}`;
  // Stage 7 is complete only when every ticket is done or stuck with its reason (PIPELINE.md § Completion criteria).
  // Read as committed: an uncommitted `**Status:** done` is a hand edit, not a landed ticket.
  const issues = path.join(control, 'tracker', slug, 'issues');
  if (status === 'reviewing' && fs.existsSync(issues)) {
    const { duplicates } = ticketFiles(issues);
    if (duplicates.length) return `build is not complete: ${duplicates.map((d) => `${path.basename(d.file)}: ${d.problems[0]}`).join('; ')}; renumber it`;
    const open = [...ticketFiles(issues).files].map(([id, file]) => [id, parseTicket(committedText(control, path.relative(control, file)) ?? '').status ?? 'uncommitted']).filter(([, s]) => !['done', 'stuck'].includes(s));
    if (open.length) return `build is not complete: ${open.map(([id, s]) => `${id} (${s})`).join(', ')}; each ticket is done or marked stuck with its reason first`;
  }
  if (status === 'done') {
    const problems = finalVerdictProblems(repo, control, slug);
    if (problems.length) return `${slug} is not done: ${problems.join('; ')}`;
    // tick 10 returns the run worktree, which a dirty tree refuses; refuse here, before anything is written.
    const wt = readJson(path.join(control, 'runs', slug, 'worktrees.json')).run;
    // A treehouse that cannot list its slots is no reason to refuse a clean run: the dirty check below still runs.
    let lent = null;
    try { lent = wt?.state === 'active' ? lentAway(workspaceOf(repo, control), wt, slug) : null; } catch { /* treated as ours */ }
    if (wt?.state === 'active' && wt.backend !== 'borrowed' && wt.path && fs.existsSync(wt.path) && !notWorktreeRoot(wt.path) && !lent && git(wt.path, ['status', '--porcelain'])) {
      return `${slug} is not done: the run worktree ${wt.path} has uncommitted changes; commit them on ${wt.branch} or discard them, so the move to done can return it`;
    }
  }
  return null;
}

/**
 * The artifact each middle registry step stands on (PIPELINE.md § Completion criteria), so the registry cannot be
 * walked forward with nothing behind it just to silence `check`. Returns what is missing, or null.
 */
function stepEvidence(control, slug, status) {
  const run = path.join(control, 'runs', slug);
  if (status === 'planning' && readJson(path.join(run, 'worktrees.json'))?.run?.state !== 'active') {
    return `no active run worktree; \`goal.mjs worktree get ${slug}\` it at stage 0c`;
  }
  // Stage 8 reviews the whole run against review_base, so 0c cannot finish without it.
  if (status === 'planning' && !nowReviewBase(control, slug)) return `NOW records no review_base; write \`- review_base: <sha>\` (the run worktree's HEAD) at stage 0c`;
  if (status === 'specced' && !fs.existsSync(path.join(run, 'spec.md'))) return `runs/${slug}/spec.md is missing; stage 5 writes it`;
  if (status === 'ticketed') {
    const issues = path.join(control, 'tracker', slug, 'issues');
    const local = fs.existsSync(issues) && ticketFiles(issues).files.size > 0;
    const todo = path.join(run, 'todo.md');
    const table = fs.existsSync(todo) && /^## Tickets[^\n]*\n\s*[|-]/m.test(fs.readFileSync(todo, 'utf8'));
    if (!local && !table) return `no tickets in tracker/${slug}/issues and no ticket table in todo.md; stage 6 writes them`;
  }
  return null;
}

// An open-ended backlog ("fix all 422 open Linear issues", "every open bug") is batched, never admitted as one run (BOOTSTRAP.md step 5).
const BACKLOG = /\b(all|every)(\s+(the|open|remaining|outstanding|current|\d+|linear|github|jira|[a-z]+'s))*\s+(issue|ticket|bug|todo|pr|pull request)s?\b|\b\d{2,}\s+(open\s+)?(\w+\s+)?(issues|tickets|bugs|prs)\b/i;

/** A control-plane file as HEAD holds it, or null when HEAD has none. Gates read this, never the working tree. */
function committedText(control, rel) {
  const shown = spawnSync('git', ['-C', control, 'show', `HEAD:${rel}`], { encoding: 'utf8', maxBuffer: 1 << 30 });
  return shown.status === 0 ? shown.stdout : null;
}

/** The `- review_base: <sha>` NOW records (BOOTSTRAP.md § 0c), or null. */
function nowReviewBase(control, slug) {
  const ledger = path.join(control, 'runs', slug, 'ledger.md');
  const now = fs.existsSync(ledger) ? fs.readFileSync(ledger, 'utf8').split(/^## /m).find((s) => s.startsWith('NOW')) : '';
  return (now ?? '').match(/review_base:\s*([0-9a-f]{7,40})\b/)?.[1] ?? null;
}

/** The branch a run integrates on: its run worktree's branch (the target itself in supervisor mode), else the registry's target. */
function runBranch(control, entry) {
  return readJson(path.join(control, 'runs', entry.slug, 'worktrees.json')).run?.branch ?? entry.target ?? null;
}

const ancestorOf = (cwd, a, b) => spawnSync('git', ['-C', cwd, 'merge-base', '--is-ancestor', a, b]).status === 0;

/** How many control-plane commits changed `rel`. */
function commitsTouching(control, rel) {
  const log = spawnSync('git', ['-C', control, 'log', '--format=%H', '--', rel], { encoding: 'utf8' });
  return log.status === 0 ? log.stdout.split('\n').filter(Boolean).length : 0;
}

/**
 * A run is done only on the verdict `goal.mjs verdict` wrote (CLOSE.md step 8), committed, whose review and verify files
 * are unchanged since, whose review_base is NOW's, and whose review_head is still the tip of the branch it reviewed.
 */
function finalVerdictProblems(repo, control, slug) {
  const rel = path.join('runs', slug, 'final-verdict.json');
  if (!fs.existsSync(path.join(control, rel))) return [`${rel} is missing; \`goal.mjs verdict ${slug}\` writes it at stage 8`];
  const committed = committedText(control, rel);
  if (committed === null || committed !== fs.readFileSync(path.join(control, rel), 'utf8')) return [`${rel} has uncommitted edits`];
  let v;
  try { v = JSON.parse(committed); } catch { return [`${rel} is not JSON`]; }
  if (v?.written_by !== 'goal.mjs verdict') return [`${rel} was not written by \`goal.mjs verdict ${slug}\`, so no committed review stands behind it: commit the final reviewer's message verbatim as runs/${slug}/review.md (it must end in { "verdict", "head", "open" }; a review from before this rule that lacks it is re-run), then \`goal.mjs verdict ${slug}\``];
  const problems = [];
  if (v.verdict !== 'ship') problems.push(`${rel} verdict is ${JSON.stringify(v.verdict)}, not "ship"`);
  for (const key of ['review', 'verify']) {
    if (!v[key]) continue;
    const text = committedText(control, v[key].path);
    if (text === null || sha256(text) !== v[key].sha256) problems.push(`${v[key].path} changed since the verdict; run \`goal.mjs verdict ${slug}\` again`);
  }
  const base = nowReviewBase(control, slug);
  if (!base || !v.review_base?.startsWith(base)) problems.push(`${rel} review_base ${v.review_base} is not NOW's review_base ${base}`);
  const ws = workspaceOf(repo, control);
  const tip = commitOf(ws, v.target);
  if (!tip) problems.push(`${rel} names target ${v.target}, which is not in this repository`);
  else if (tip !== v.review_head) problems.push(`${v.target} is at ${tip.slice(0, 12)} but the final review saw ${String(v.review_head).slice(0, 12)}; re-verify what landed since, then \`goal.mjs verdict ${slug}\` again`);
  return problems;
}

/**
 * Write stage 8's verdict from the reviewers' own output (CLOSE.md step 8), so no orchestrator types one. The review subagent's
 * final message is committed verbatim at runs/<slug>/review.md and the re-verification's at verify.md (review.md alone when
 * the review cited nothing to fix); the last of them ends in `{ "verdict": "ship" | "no-ship", "head": "<sha it read>",
 * "open": [<finding>, …] }`. Refused unless that says ship with nothing open about the integration branch's current tip, and
 * past MAX_VERIFY_ROUNDS rewrites of the verdict file, so the review→fix loop is bounded here, not in prose.
 */
export function verdict(repo, slug) {
  assertSlug(slug);
  const control = requireControl(repo);
  return withLock(repo, 'registry', () => {
    const entry = readRegistry(control).find((r) => r.slug === slug);
    if (!entry) throw new Refusal(`no run ${slug} in runs.json`);
    if (entry.status !== 'reviewing') throw new Refusal(`${slug} is ${entry.status}; the verdict is written at stage 8, while the run is reviewing`);
    const cited = {};
    for (const name of ['review.md', 'verify.md']) {
      const rel = path.join('runs', slug, name);
      if (!fs.existsSync(path.join(control, rel))) continue;
      const text = committedText(control, rel);
      if (text === null || text !== fs.readFileSync(path.join(control, rel), 'utf8')) throw new Refusal(`${rel} has uncommitted edits; commit the reviewer's message verbatim with \`goal.mjs commit\``);
      cited[name.slice(0, -3)] = { path: rel, sha256: sha256(text), text };
    }
    if (!cited.review) throw new Refusal(`runs/${slug}/review.md is not committed; save the review subagent's final message there verbatim and \`goal.mjs commit\` it (CLOSE.md step 8)`);
    const last = cited.verify ?? cited.review;
    const rounds = commitsTouching(control, last.path);
    if (rounds > MAX_VERIFY_ROUNDS) throw new Refusal(`${last.path} was rewritten ${rounds} times; stage 8 is one review and one re-verification, so \`goal.mjs stop ${slug} "final review did not converge"\` and carry the open findings to a follow-up run`);
    const v = receiptJson(last.text);
    if (!v || typeof v !== 'object' || !['ship', 'no-ship'].includes(v.verdict) || typeof v.head !== 'string' || !Array.isArray(v.open)) {
      throw new Refusal(`${last.path} ends in no JSON object { "verdict": "ship" | "no-ship", "head": "<sha it read>", "open": [<finding>, …] }; the reviewer's brief asks for it (CLOSE.md step 8)`);
    }
    if (v.verdict !== 'ship' || v.open.length) {
      throw new Refusal(`${last.path} says ${v.verdict} with ${v.open.length} finding(s) open (${v.open.slice(0, 3).map(String).join('; ')}); fix them within the round budget, or \`goal.mjs stop ${slug} "<findings>"\` and carry them to a follow-up run`);
    }
    const ws = workspaceOf(repo, control);
    const target = runBranch(control, entry);
    const head = target ? commitOf(ws, target) : null;
    if (!head) throw new Refusal(`${slug} has no integration branch to review (worktrees.json run.branch)`);
    // A commit id, never a name: `"head": "main"` resolves to the tip whatever the reviewer read.
    if (!/^[0-9a-f]{7,40}$/.test(String(v.head)) || commitOf(ws, v.head) !== head) throw new Refusal(`${last.path} read ${v.head}, but ${target} is at ${head.slice(0, 12)}; re-verify what landed since`);
    const base = nowReviewBase(control, slug);
    const baseSha = base ? commitOf(ws, base) : null;
    if (!baseSha || !ancestorOf(ws, baseSha, head)) throw new Refusal(`NOW's review_base ${base} is not an ancestor of ${target}; the review must cover the whole run`);
    const out = { verdict: 'ship', target, review_head: head, review_base: baseSha, written_by: 'goal.mjs verdict' };
    for (const [key, f] of Object.entries(cited)) out[key] = { path: f.path, sha256: f.sha256 };
    const rel = path.join('runs', slug, 'final-verdict.json');
    const sha = writeAndCommit(repo, control, `[${slug}] verdict ship @ ${head.slice(0, 12)}`, { [rel]: `${JSON.stringify(out, null, 2)}\n` }, { owner: 'verdict' });
    return { ...out, commit: sha };
  });
}

/** Park a run: STOP and the `stopped` status (remembering the one it replaced) land in one commit, or neither does. */
export function stop(repo, slug, reason) {
  assertSlug(slug);
  const control = requireControl(repo);
  return withLock(repo, 'registry', () => {
    refuseUncommittedStageEdits(control, ['runs.json']);
    const runs = readRegistry(control);
    const entry = runs.find((r) => r.slug === slug);
    const writes = { [path.join('runs', slug, 'STOP')]: `${reason}\n` };
    if (entry && entry.status !== 'stopped') {
      entry.stoppedFrom = entry.status;
      entry.status = 'stopped';
      writes['runs.json'] = `${JSON.stringify(runs, null, 2)}\n`;
    }
    fs.mkdirSync(path.join(control, 'runs', slug), { recursive: true });
    writeAndCommit(repo, control, `[${slug}] stop: ${reason}`, writes, { owner: 'registry' });
    return `stopped ${slug}`;
  });
}

/** Append one Events line stamped with the real local clock, so no agent writes a time it guessed. */
export function event(repo, slug, stage, text) {
  if (/[\r\n]/.test(stage + text)) throw new Error('an event is one line');
  assertSlug(slug);
  const control = requireControl(repo);
  const rel = path.join('runs', slug, 'ledger.md');
  if (!fs.existsSync(path.join(control, rel))) throw new Error(`${slug} has no ledger at ${rel}`);
  // A failed commit takes its line back out, so a retried event (a helper start among them) is not refused by a ghost.
  return withLock(repo, 'control', () => restoringOnThrow([path.join(control, rel)], () => {
    appendEvent(path.join(control, rel), stage, text);
    return commit(repo, `[${slug}] [${stage}] ${text}`, [rel]);
  }));
}

function appendEvent(file, stage, text) {
  fs.writeFileSync(file, withEvent(fs.readFileSync(file, 'utf8'), stage, text));
}

/** `body` with one Events line appended, stamped with the real local clock. */
function withEvent(body, stage, text) {
  const now = new Date();
  const hhmm = [now.getHours(), now.getMinutes()].map((n) => String(n).padStart(2, '0')).join(':');
  return `${body}${body.endsWith('\n') ? '' : '\n'}- ${hhmm} [${stage}] ${text}\n`;
}

/** Undo a stop once its cause is fixed: remove STOP and put back the registry status it replaced. */
export function resume(repo, slug) {
  assertSlug(slug);
  const control = requireControl(repo);
  return withLock(repo, 'registry', () => {
    const rel = path.join('runs', slug, 'STOP');
    if (!fs.existsSync(path.join(control, rel))) throw new Error(`${slug} is not stopped`);
    refuseUncommittedStageEdits(control, ['runs.json']);
    const runs = readRegistry(control);
    const entry = runs.find((r) => r.slug === slug);
    const writes = { [rel]: null };
    if (entry?.status === 'stopped') {
      // Gated before anything is written: a refused resume leaves STOP and the stopped status together.
      const to = entry.stoppedFrom ?? 'bootstrapping';
      const refused = statusGate(repo, control, slug, to, { restoring: true });
      if (refused) throw new Refusal(`${refused}; the run stays stopped`);
      entry.status = to;
      delete entry.stoppedFrom;
      writes['runs.json'] = `${JSON.stringify(runs, null, 2)}\n`;
    }
    writeAndCommit(repo, control, `[${slug}] resume`, writes, { owner: 'registry' });
    return `resumed ${slug}`;
  });
}

// keep-going nudges only an id of this shape, so init and adopt refuse any other: the run would register and never be nudged.
const AGENT_ID = /^[A-Za-z0-9._-]{1,128}$/;
function assertAgentId(agent) {
  if (!AGENT_ID.test(agent)) throw new UsageError(`--agent is a session id of letters, digits, . _ - (at most 128), got "${agent}"`);
}

/** A new session takes over a run (LEDGER.md re-entry): `agent` is who keep-going nudges and the guard releases. */
export function adopt(repo, slug, { agent = null, harness = null } = {}) {
  assertSlug(slug);
  for (const [flag, value] of [['--agent', agent], ['--harness', harness]]) {
    if (typeof value !== 'string' || !value.trim()) throw new UsageError(`adopt needs ${flag}: \`goal.mjs adopt <slug> --agent <this session's id> --harness <harness name>\``);
  }
  assertAgentId(agent);
  const control = requireControl(repo);
  return withLock(repo, 'registry', () => {
    refuseUncommittedSoleEdits(control, ['runs.json']);
    const runs = readRegistry(control);
    const entry = runs.find((r) => r.slug === slug);
    if (!entry) throw new Refusal(`no run ${slug} in runs.json`);
    if (['done', 'dry-run'].includes(entry.status)) throw new Refusal(`${slug} is ${entry.status}; there is nothing to take over`);
    if (entry.agent === agent && entry.harness === harness) return `${slug} already belongs to ${agent}`;
    const from = `${entry.agent ?? 'nobody'} (${entry.harness ?? '?'})`;
    // The words the owner sent the earlier session still count (`ownerWords`).
    if (entry.agent) entry.priorAgents = [...new Set([...(entry.priorAgents ?? []), entry.agent])];
    Object.assign(entry, { agent, harness, adoptedAt: new Date().toISOString() });
    writeAndCommit(repo, control, `[${slug}] adopt: ${from} → ${agent} (${harness})`, { 'runs.json': `${JSON.stringify(runs, null, 2)}\n` }, { owner: 'registry' });
    return `${slug} now belongs to ${agent} (${harness}); was ${from}`;
  });
}

// ---------------------------------------------------------------- next

/**
 * The todo.md stage lines: `- [x] 0b setup` or `- [ ] 7 build`, one per line under `## Stages`. Maps stage id → ticked.
 * Only that section is read: a checkbox line for ticket 10 under `## Tickets` was taken for stage 10.
 */
export function parseTodo(text) {
  const tickedById = new Map();
  const stages = text.split(/^## /m).find((section) => /^Stages\b/.test(section)) ?? '';
  for (const line of stages.split('\n')) {
    const m = line.match(/^- \[( |x)\] (\S+)\b/);
    if (m && STAGES.some((s) => s.id === m[2])) tickedById.set(m[2], m[1] === 'x');
  }
  return tickedById;
}

const resumeAt = (slug, stage, reason) => ({ slug, stage: stage.id, name: stage.name, phase: stage.phase, reason });

/** The registry status a run needs once `stage` is ticked: the floor of the stage after it, `done` after the last. */
const statusAfter = (index) => (STAGES[index + 1] ? FLOOR_OF.get(STAGES[index + 1].id) : 'done');

/** Index of the first stage a registry status leaves open: every stage before it is finished work. */
const openStage = (status) => STAGES.findIndex((s) => RUN_ORDER.indexOf(FLOOR_OF.get(s.id)) >= RUN_ORDER.indexOf(status));

/** The stage whose tick moves the registry to `status` (planning → 0c, specced → 5b, ticketed and building → 6b, reviewing → 7, done → 10). */
const NOT_A_BUG = /\bnot a (product )?bug\b/i;
/** The entries of bugs.md: each starts at a `## ` heading or a top-level `- [` item. */
const bugEntries = (text) => text.split(/^(?=## |- \[)/m).filter((e) => /^(## |- \[)/.test(e));

/**
 * The first line of each bugs.md entry (a `## ` heading or a top-level `- [` item) that names no action. An entry whose
 * only action is `ticket NN` stays open once every ticket it names is in `done`: the ticket closed without the entry
 * saying the bug was fixed, so the fix was never checked.
 */
// ponytail: keyword match on free text, so "fixed" anywhere passes; a structured Action: field if runs game it.
export function unresolvedBugs(text, done = new Set()) {
  return bugEntries(text)
    .filter((e) => {
      const t = e.replace(/\bnot (yet )?fixed\b/gi, '');
      if (/\b(fixed|resolved)\b|\bblocker\b/i.test(t) || NOT_A_BUG.test(t)) return false;
      const refs = [...t.matchAll(/\bticket\s+#?(\d+)/gi)].map((m) => ticketId(m[1]));
      return !refs.length || refs.every((id) => done.has(id));
    })
    .map((e) => e.split('\n')[0].trim().slice(0, 120));
}

/**
 * Every bugs.md entry carrying the `not a bug` label, with the line that says why. The label closes an entry on the
 * orchestrator's word (a run relabelled an entry routed to the owner to get past a tick), so `next`
 * lists each one for the owner to judge at hand-back. Any entry with the label is listed, whatever else it says.
 */
export function dismissedBugs(text) {
  return bugEntries(text).filter((e) => NOT_A_BUG.test(e)).map((e) => {
    const lines = e.split('\n').map((l) => l.trim());
    return { entry: lines[0].slice(0, 120), reason: lines.find((l) => NOT_A_BUG.test(l)).slice(0, 240) };
  });
}

/** Decisions still waiting for an answer: `- D<n> (open) …` lines in log.md (LEDGER.md § Layout, log.md). */
export function openDecisions(text) {
  return [...text.matchAll(/^- (D\d+) \(open\)[ \t]*(.*)$/gm)].map((m) => `${m[1]} ${m[2].slice(0, 80)}`.trim());
}

/** Answered owner decisions, `- D<n> … (source: owner)`: every contract carries them, so no brief restates them by hand. */
export function ownerDecisions(text) {
  return text.split('\n').filter((l) => /^- D\d+ (?!\(open\)).*\(source: owner\b/.test(l));
}

const sessionsDir = () => process.env.TO_AUTO_SESSIONS || path.join(os.homedir(), '.local', 'state', 'to-auto-sessions');

/**
 * Text the owner wrote, the only source of authority (CORE.md, Autonomous): every prompt the owner sent in the run's
 * session, as the harness's prompt hook kept it (`to-auto-guard.mjs` appends `<sessions>/<agent>.owner.jsonl`; no goal.mjs
 * command writes there). On a harness with no such hook nothing was kept, and the objective `init` registered is all there is.
 */
export function ownerWords(entry, sessions = sessionsDir()) {
  const kept = [];
  for (const agent of [...(entry.priorAgents ?? []), entry.agent].filter(Boolean)) {
    let lines = [];
    try { lines = fs.readFileSync(path.join(sessions, `${agent}.owner.jsonl`), 'utf8').split('\n').filter(Boolean); } catch { /* this session kept none */ }
    for (const line of lines) {
      try {
        const { at, text } = JSON.parse(line);
        if (typeof text === 'string' && text.trim()) kept.push({ source: `owner ${at}`, text, at });
      } catch { /* a torn line is no words */ }
    }
  }
  return kept.length ? kept : [{ source: 'objective', text: entry.objective ?? '' }];
}

/**
 * Where the owner wrote `quote`: the source of the first of `words` that holds it as whole words (case and spacing aside),
 * or null. A quote shorter than `minWords` words stands only when it is a whole message, so one common word cited from a
 * long prompt proves nothing.
 */
export function ownerQuote(quote, words, minWords) {
  const q = norm(quote);
  if (!q) return null;
  const whole = new RegExp(`(?<![\\w-])${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`);
  const short = q.split(' ').length < minWords;
  // flat, as prohibited reads it: a quote found here is one prohibited judges, and one spanning two list items is none.
  return words.find(({ text }) => (short ? flat(text) === q : whole.test(flat(text))))?.source ?? null;
}

// What a grant's quotation must name for a target of each kind, beside the target itself.
const NAMES_CI = /\b(?:ci|pipelines?|workflows?)\b/i;
const NAMES_MIGRATION = /\b(?:migrations?|schema)\b/i;
const NAMES_PUSH = /\b(?:push|pushed|pushing|publish)\b/i;
const NAMES_PR = /\b(?:prs?|pull requests?|merge requests?)\b/i;
const NAMES_ANY_REMOTE = /\b(?:any|every|all)\s+(?:of\s+the\s+)?remotes?\b|\banywhere\b|\bwherever\b/i;
const GRANT_TARGET = /^(?:push:(?:\*|[\w.-]+)|pr)$/;
const reEscape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ponytail: a negation in the four words before the quote, in its first three words, or a bare one ("do not", "never") that
// leads the sentence into it ("do not, under any circumstances, push") reads as a prohibition; wording past that ("I would
// rather you did not push") still passes. The owner reads every grant at hand-back.
const NEGATION = /\b(?:never|not|no|don't|dont|do not|without|avoid|stop|forbid\w*|mustn't|shouldn't|won't|can't|cannot)\b/;
const ACTION = /\b(?:push\w*|publish\w*|prs?|pull requests?|merge requests?|ci|pipelines?|workflows?|migrations?|schema|edit\w*|chang\w*|touch\w*|open\w*|merg\w*)\b/;
const SENTENCES = /[.!?;:]/;
/** `text` normalized with a list item or a blank line kept as a sentence end, so each item of a bulleted prompt is its
 *  own sentence while a hard-wrapped one stays whole ("never push\nto origin"). */
const flat = (text) => norm(text.replace(/\n\s*\n|\n(?=[ \t]*(?:[-*+]|\d+[.)])\s)/g, ' ; '));
/** Whether a clause says not to before it says what: "never push to lab", not "push to lab without waiting". */
const negated = (c) => { const m = ACTION.exec(c); return NEGATION.test(m ? c.slice(0, m.index) : c); };
/** Whether `lead` (a sentence up to some point) ends under a bare negation ("do not, ever,"): one of three words or fewer
 *  carries over the clauses after it until one names an action or a `but` turns the sentence. */
function leadingNegation(lead) {
  let neg = false;
  for (const [i, c] of lead.split(/(,|\bbut\b)/).entries()) {
    if (i % 2) { if (c === 'but') neg = false; continue; }
    if (ACTION.test(c)) neg = false;
    else if (NEGATION.test(c) && c.trim().split(' ').length <= 3) neg = true;
  }
  return neg;
}
/** Whether every place the owner wrote `quote` says not to: "never push to origin" grants no `push:origin`. */
function prohibited(quote, words) {
  const q = norm(quote);
  const at = new RegExp(`(?<![\\w-])${reEscape(q)}(?![\\w-])`, 'g');
  const reads = [];
  for (const { text } of words) {
    const t = flat(text);
    for (const m of t.matchAll(at)) {
      const sentence = t.slice(0, m.index).split(SENTENCES).at(-1);
      const before = sentence.split(' ').filter(Boolean).slice(-4).join(' ');
      reads.push(NEGATION.test(`${before} ${q.split(' ').slice(0, 3).join(' ')}`) || leadingNegation(sentence));
    }
  }
  return reads.length > 0 && reads.every(Boolean);
}

/** Whether `text` tells the run not to touch `target`: a clause that names it with a negation, or after one ("do not, ever, push to origin"). */
function forbids(text, target) {
  return flat(text).split(SENTENCES).some((sentence) => {
    const parts = sentence.split(/(,|\bbut\b)/);
    return parts.some((c, i) => i % 2 === 0 && forbidsNames(c, target, sentence) && (negated(c) || leadingNegation(parts.slice(0, i).join(''))));
  });
}
/** Whether a clause names `target` for a prohibition: as a grant would; as a push to any remote or to none in particular
 *  ("do not push"), which covers every remote; or by the remote alone in a sentence about pushing ("push to lab, not origin"). */
// ponytail: "to <word>" reads as a destination, so "never push to github" leaves a push:origin grant standing.
const forbidsNames = (c, target, sentence) => quoteNames(c, target) || (target.startsWith('push:') && NAMES_PUSH.test(sentence)
  && ((NAMES_PUSH.test(c) && (NAMES_ANY_REMOTE.test(c) || !/\bto\b/.test(c))) || (target !== 'push:*' && new RegExp(`(?<![\\w-])${reEscape(target.slice(5).toLowerCase())}(?![\\w-])`).test(c))));

/** The first owner message sent after the last one holding `quote` that forbids one of `targets`, or null: the owner's
 *  latest word on a target wins, so "never push to origin" after a grant revokes it and saying it again lifts that. */
function laterProhibition(quote, targets, words) {
  const holds = (w) => Boolean(ownerQuote(quote, [w], 3));
  // Only a message that asks renews: "never push to lab when green" holds the quote and forbids it.
  const said = words.filter((w) => w.at && holds(w) && !prohibited(quote, [w])).map((w) => w.at).sort().at(-1);
  return said ? words.find((w) => w.at > said && (targets.some((t) => forbids(w.text, t)) || (holds(w) && prohibited(quote, [w]))))?.source ?? null : null;
}

/** Whether a recorded grant still reads as the owner's words that name its targets and do not forbid them, nor `target`,
 *  the one it is asked to cover now (`push:origin` under a `push:*` grant). The guard re-checks each grant in runs.json,
 *  which a hand edit could change; only goal.mjs grant writes one that stands. */
export function grantStands(entry, g, target = null) {
  if (typeof g?.quote !== 'string' || !Array.isArray(g.paths)) return false;
  const words = ownerWords(entry);
  const targets = target && !g.paths.includes(target) ? [...g.paths, target] : g.paths;
  return Boolean(ownerQuote(g.quote, words, 3)) && !prohibited(g.quote, words) && !laterProhibition(g.quote, targets, words) && g.paths.every((t) => quoteNames(g.quote, t));
}

/** Whether the owner's quoted words name `target`: the path, its file name or a folder above it, or the word for its class. */
function quoteNames(quote, target) {
  const q = norm(quote);
  if (target === 'pr') return NAMES_PR.test(q);
  // A push grant names where: "push only to the lab remote" grants push:lab, never push:origin; push:* needs "any remote".
  if (target === 'push:*') return NAMES_PUSH.test(q) && NAMES_ANY_REMOTE.test(q);
  if (target.startsWith('push:')) return NAMES_PUSH.test(q) && new RegExp(`(?<![\\w-])${reEscape(target.slice(5).toLowerCase())}(?![\\w-])`).test(q);
  const root = claimRoot(target).replace(/\/$/, '').toLowerCase();
  const parts = root.split('/');
  const named = [root, parts.at(-1), ...parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'))].filter((n) => n.length > 2);
  if (named.some((n) => q.includes(n))) return true;
  const kind = guardedKind(target);
  return (kind === 'ci' && NAMES_CI.test(q)) || (kind === 'migration' && NAMES_MIGRATION.test(q));
}

/** Decisions tagged `(source: owner)` whose line quotes nothing the owner wrote: an orchestrator's reading is not the owner's word. */
export function unquotedOwnerDecisions(text, words) {
  return ownerDecisions(text).filter((l) => ![...l.matchAll(/"([^"]+)"/g)].some(([, q]) => ownerQuote(q, words, 2))).map((l) => l.match(/^- (D\d+)/)[1]);
}

export function tickingStage(status) {
  const at = RUN_ORDER.indexOf(status);
  return STAGES.find((s, i) => RUN_ORDER.indexOf(statusAfter(i)) >= at)?.id ?? null;
}

/** The whole NOW block of a run's ledger, '' when there is none. */
const nowBlock = (control, slug) => {
  const ledger = path.join(control, 'runs', slug, 'ledger.md');
  return (fs.existsSync(ledger) ? fs.readFileSync(ledger, 'utf8').split(/^## /m).find((s) => s.startsWith('NOW')) : '') ?? '';
};
const runText = (control, slug, name) => { try { return fs.readFileSync(path.join(control, 'runs', slug, name), 'utf8'); } catch { return ''; } };
const decided = (control, slug, tags) => new RegExp(`^- D\\d+ \\[(?:${tags.join('|')})\\]`, 'm').test(runText(control, slug, 'log.md'));
/** The newest `[<slug>] tick <id>:` commit, or null. */
const tickCommit = (control, slug, id) => runCommits(control, slug).find((c) => c.subject.startsWith(`[${slug}] tick ${id}: `) && !c.subject.includes('catch-up'))?.sha ?? null;

// The skill each stage follows (SKILL.md § Loading skills). `next` lists the ones to load (again); the tick refuses a
// stage whose skill this run never loaded. A run followed five of them from memory, 8 hours and three compactions after
// it last read one.
// ponytail: 5, 6 and 7 are listed by `next` but not refused by the tick: the ready-source and bug routes tick them without
// the skill. Refuse them too once the route is a field the scripts can read.
const STAGE_SKILLS = { 1: ['ask-matt'], 4: ['grill-with-docs', 'grilling', 'domain-modeling'], 5: ['to-spec'], 6: ['to-tickets'], 7: ['implement-spec'], 10: ['retro'] };
const SKILLS_ENFORCED = new Set(['1', '4', '10']);

/** The skills a stage follows. Stage 4 of a single-ticket feature (PLAN.md § Single-ticket feature) replaces the interview with the defensive-design check. */
function stageSkills(control, slug, id) {
  if (String(id) === '4' && /^- D\d+ \[4\][^\n]*single-ticket feature/m.test(runText(control, slug, 'log.md'))) return ['defensive-design'];
  return STAGE_SKILLS[id] ?? [];
}

/** Skills `matt.mjs resolve <name> --slug <slug>` recorded for the run: name → whether its last load is after the last compaction. */
function skillLoads(control, slug) {
  const lines = runText(control, slug, 'ledger.md').split('\n');
  const compacted = lines.findLastIndex((l) => /^- \d\d:\d\d \[compact\] /.test(l));
  const loads = new Map();
  lines.forEach((l, i) => {
    const name = l.match(/^- \d\d:\d\d \[skill\] (\S+)/)?.[1];
    if (name) loads.set(name, i > compacted);
  });
  return loads;
}

/** The reconcile gate's notes, `notes/reconcile-<n>.md` in round order: each lists its open items as `- X<n>: …` lines, or none. */
function reconcileRounds(control, slug) {
  const dir = path.join(control, 'runs', slug, 'notes');
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^reconcile-\d+\.md$/.test(f)).sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0])) : [];
  return names.map((name) => ({ name, items: [...fs.readFileSync(path.join(dir, name), 'utf8').matchAll(/^- (X\d+)\b/gm)].map((m) => m[1]) }));
}

/**
 * What a stage's tick checks beyond its artifact (PIPELINE.md § Completion criteria): `says` is printed by `next`, `check`
 * returns what is missing. These were prose a run ticked past: a reconcile gate closed over four unchecked edits, stages
 * ticked with an empty log, tickets drafted before the spec was final. A stage ticked `--skipped` runs none of them.
 */
/** Whether a committed hand-back still says what the run's state says now: only the `used:` clock may have moved. */
export const handbackFresh = (text, now) => {
  const clockless = (t) => t.replace(/^(- used: )\d+h\d\d /m, '$1');
  return clockless(text).startsWith(clockless(now));
};

const STAGE_CHECKS = {
  '0d': {
    says: 'runs/<slug>/baseline.txt is committed, NOW carries commands:, budgets:, baseline:, nested: and worker:, and a limit that is not the default has a sourced `budget:` line in log.md',
    check: ({ control, slug }) => {
      const now = nowBlock(control, slug);
      const missing = ['commands', 'budgets', 'baseline', 'nested', 'worker'].filter((f) => !new RegExp(`\\b${f}:\\s*\\S`).test(now));
      const limits = budgetLimits(control, slug);
      const moved = Object.keys(BUDGET_DEFAULTS).filter((k) => limits[k] !== null && limits[k] !== BUDGET_DEFAULTS[k]);
      const sourced = /\bbudget\b.*\(source: [^)]+\)/i.test(runText(control, slug, 'log.md'));
      return [
        ...(committedText(control, path.join('runs', slug, 'baseline.txt')) !== null ? [] : [`runs/${slug}/baseline.txt is not committed (the per-test set from 3 suite runs): \`goal.mjs commit\` it`]),
        ...(missing.length ? [`NOW has no ${missing.map((f) => `${f}:`).join(', ')}`] : []),
        ...(moved.length && !sourced ? [`NOW budgets: sets ${moved.map((k) => `${k} ${limits[k]} (default ${BUDGET_DEFAULTS[k]})`).join(', ')} and log.md has no \`budget: <old> -> <new> (source: <who>)\` line saying who set it`] : []),
      ];
    },
  },
  1: {
    says: 'log.md has a decision tagged [1] (the route), written now, not after the stage',
    check: ({ control, slug }) => (decided(control, slug, ['1', 'route']) ? [] : [`runs/${slug}/log.md has no decision tagged [1]: log the route (\`- D<n> [1] Q: route? → A: … (source: …)\`) before the tick`]),
  },
  4: {
    says: 'log.md has the grilling answers, each a decision tagged [4]',
    check: ({ control, slug }) => (decided(control, slug, ['4', 'grill']) ? [] : [`runs/${slug}/log.md has no decision tagged [4]: every grilling answer is logged before the tick`]),
  },
  '5b': {
    says: 'the newest notes/reconcile-<n>.md lists no item, or every item it lists (`- X<n>: …`) has a line in log.md that names it with (source: kun)',
    check: ({ control, slug }) => {
      const rounds = reconcileRounds(control, slug);
      if (!rounds.length) return [`runs/${slug}/notes/ has no reconcile-<n>.md: the reconciliation gate writes one per round (references/reconcile-brief.md)`];
      const log = runText(control, slug, 'log.md');
      const open = rounds.at(-1).items.filter((id) => !log.split('\n').some((l) => new RegExp(`\\b${id}\\b`).test(l) && /\(source: kun\b/.test(l)));
      return open.length ? [`${rounds.at(-1).name} still lists ${open.join(', ')} with no \`(source: kun)\` ruling in log.md: run another round on the fixed spec, or past the round budget send each to /kun. The orchestrator never closes the gate on edits nobody checked`] : [];
    },
  },
  '6b': {
    says: 'frontier reports no malformed ticket and no overlap, todo.md has the ticket table, every ticket was committed after the tick of 5b, and `goal.mjs probe <slug>` passes',
    check: ({ repo, control, slug }) => {
      const issues = path.join(control, 'tracker', slug, 'issues');
      if (!fs.existsSync(issues) || !ticketFiles(issues).files.size) return [];
      const problems = [];
      const gate = frontier(control, slug);
      if (gate.malformed.length || gate.conflicts.length) problems.push(`\`goal.mjs frontier ${slug}\` reports ${gate.malformed.length} malformed ticket(s) and ${gate.conflicts.length} overlap(s)`);
      if (!/^## Tickets[^\n]*\n\s*[|-]/m.test(runText(control, slug, 'todo.md'))) problems.push('todo.md has no ticket table under ## Tickets');
      const loose = [...ticketFiles(issues).files].filter(([, file]) => committedText(control, path.relative(control, file)) !== fs.readFileSync(file, 'utf8')).map(([id]) => id);
      if (loose.length) problems.push(`ticket(s) ${loose.join(', ')} are not committed as they stand: \`goal.mjs commit\` each`);
      const reconciled = tickCommit(control, slug, '5b');
      const early = reconciled ? [...ticketFiles(issues).files].filter(([, file]) => {
        const last = spawnSync('git', ['-C', control, 'log', '-1', '--format=%H', '--', path.relative(control, file)], { encoding: 'utf8' }).stdout.trim();
        return last && !ancestorOf(control, reconciled, last);
      }).map(([id]) => id) : [];
      if (early.length) problems.push(`ticket(s) ${early.join(', ')} were last committed before the spec was reconciled (the tick of 5b): check each against the final spec.md and commit what changes`);
      const run = readJson(path.join(control, 'runs', slug, 'worktrees.json')).run;
      if (run?.state === 'active' && run.path && fs.existsSync(run.path)) {
        const bad = probe(repo, slug).tickets.filter((t) => t.problems.length);
        if (bad.length) problems.push(`\`goal.mjs probe ${slug}\` fails for ticket(s) ${bad.map((t) => t.id).join(', ')}: ${bad[0].problems[0]}`);
      }
      return problems;
    },
  },
  7: {
    says: 'every ticket is done or stuck; when NOW says nested: no, every dispatched ticket that is done has its review committed as tickets/<NN>.review.md',
    check: ({ control, slug }) => {
      if (/\bnested:\s*yes\b/.test(nowBlock(control, slug))) return [];
      const issues = path.join(control, 'tracker', slug, 'issues');
      const tickets = fs.existsSync(issues) ? [...readTickets(issues).tickets] : [];
      const rel = (id, kind) => path.join('runs', slug, 'tickets', `${id}.${kind}.md`);
      const bare = tickets.filter(([id, t]) => t.status === 'done' && committedText(control, rel(id, 'goal')) !== null && committedText(control, rel(id, 'review')) === null).map(([id]) => id);
      return bare.length ? [`ticket(s) ${bare.join(', ')} are done with no review on record: in flat mode a fresh subagent reviews each ticket's range and its final message is committed verbatim as runs/${slug}/tickets/<NN>.review.md (BUILD.md step 6). A diff the orchestrator read is not a review`] : [];
    },
  },
  9: {
    says: 'runs/<slug>/handback.md is committed and current (`goal.mjs handback <slug>` writes it from the run\'s state)',
    check: ({ repo, control, slug }) => {
      const rel = path.join('runs', slug, 'handback.md');
      const text = committedText(control, rel);
      if (text === null || text !== runText(control, slug, 'handback.md')) return [`${rel} is not committed: \`goal.mjs handback ${slug}\` writes it`];
      return handbackFresh(text, handbackText(repo, control, slug)) ? [] : [`${rel} is stale (the run's state moved since it was written): run \`goal.mjs handback ${slug}\` again`];
    },
  },
};

/**
 * Finish one stage: the only writer of todo.md's stage ticks, NOW's `- stage:` line and every forward registry move,
 * so the three cannot drift apart. The stage must be the first unticked one and its artifact must exist; when the next
 * stage needs a later registry status, the run steps there one RUN_ORDER status at a time through the same gates
 * `setRegistry` applies, and a refused gate leaves every file untouched. Re-ticking a ticked stage finishes what a
 * hand tick left undone (the registry move, and NOW when it is the last ticked stage) and commits nothing when there is
 * nothing to finish; ticking a stage the registry already passed (a todo.md left behind by hand) moves nothing. One commit.
 */
export function tick(repo, slug, id, { skipped = null } = {}) {
  assertSlug(slug);
  const index = STAGES.findIndex((s) => s.id === id);
  if (index === -1) throw new UsageError(`unknown stage ${id} (${STAGES.map((s) => s.id).join(', ')})`);
  if (skipped !== null && (!skipped.trim() || /[\r\n]/.test(skipped))) throw new UsageError('a skip reason is one non-empty line');
  const control = requireControl(repo);
  // registry then control, the order setRegistry takes them: ledger.md is also written by event under control, so it is
  // read and written under that lock or a concurrent event and this tick lose each other's line.
  const result = withLock(repo, 'registry', () => withLock(repo, 'control', () => {
    const runs = readRegistry(control);
    const entry = runs.find((r) => r.slug === slug);
    if (!entry) throw new Error(`no run ${slug} in runs.json`);
    const runDir = path.join(control, 'runs', slug);
    if (entry.status === 'stopped' || fs.existsSync(path.join(runDir, 'STOP'))) throw new Refusal(`${slug} is stopped; \`goal.mjs resume ${slug}\` first`);
    if (entry.status === 'done') throw new Refusal(`${slug} is done`);
    const todoFile = path.join(runDir, 'todo.md');
    const ledgerFile = path.join(runDir, 'ledger.md');
    if (!fs.existsSync(todoFile) || !fs.existsSync(ledgerFile)) throw new Refusal(`runs/${slug} has no todo.md or ledger.md; \`goal.mjs init\` writes them`);
    refuseUncommittedStageEdits(control, ['runs.json', path.join('runs', slug, 'todo.md'), path.join('runs', slug, 'ledger.md')]);
    const todoText = fs.readFileSync(todoFile, 'utf8');
    const ticked = parseTodo(todoText);
    const missingLines = STAGES.filter((s) => !ticked.has(s.id)).map((s) => s.id);
    if (missingLines.length) throw new Refusal(`todo.md has no line for stage(s) ${missingLines.join(', ')}; restore the lines \`goal.mjs init\` writes`);
    const firstIndex = STAGES.findIndex((s) => !ticked.get(s.id));
    const first = STAGES[firstIndex];
    if (first && index > firstIndex) throw new Refusal(`stage ${id} is not next: ${first.id} ${first.name} is the first unticked stage, so tick it first (with \`--skipped <reason>\` if it did not run)`);
    const again = ticked.get(id);
    if (again && skipped !== null) throw new UsageError(`stage ${id} is already ticked; --skipped records only a first tick`);
    const { artifact } = STAGES[index];
    if (artifact && !fs.existsSync(path.join(runDir, artifact))) throw new Refusal(`stage ${id} is not finished: runs/${slug}/${artifact} is missing`);
    const bugsFile = path.join(runDir, 'bugs.md');
    const issues = path.join(control, 'tracker', slug, 'issues');
    const done = new Set(fs.existsSync(issues) ? [...readTickets(issues).tickets].filter(([, t]) => t.status === 'done').map(([n]) => n) : []);
    const open = fs.existsSync(bugsFile) ? unresolvedBugs(fs.readFileSync(bugsFile, 'utf8'), done) : [];
    const logFile = path.join(runDir, 'log.md');
    const undecided = fs.existsSync(logFile) ? openDecisions(fs.readFileSync(logFile, 'utf8')) : [];
    const unquoted = fs.existsSync(logFile) ? unquotedOwnerDecisions(fs.readFileSync(logFile, 'utf8'), ownerWords(entry)) : [];
    if (unquoted.length) throw new Refusal(`stage ${id} cannot be ticked: runs/${slug}/log.md tags ${unquoted.join(', ')} \`(source: owner)\` but the line quotes nothing the owner wrote. Put the owner's own words in double quotes in the line, verbatim from a message they sent this session (on a harness that keeps none, from the objective), or give the decision its real source (kun, findings, codebase, default): a reading of the owner by the orchestrator is not an owner decision`);
    if (undecided.length) throw new Refusal(`stage ${id} cannot be ticked: runs/${slug}/log.md has open decision(s) ${undecided.join('; ')}; the owner or /kun answers each, and the line becomes \`- D<n> [stage] Q: … → A: … (source: …)\` (LEDGER.md § Layout, log.md)`);
    if (open.length) throw new Refusal(`stage ${id} cannot be ticked: runs/${slug}/bugs.md has entries with no action (fixed @ <sha>, ticket <NN> not yet done, blocker, or not a bug): ${open.join('; ')}. \`not a bug\` is listed to the owner at hand-back with its reason, and an entry that waits on the owner is a blocker, not \`not a bug\`. A pre-existing bug gets a ticket now (BUILD.md § Bugs found in flight, rule 3), never a known issue; an entry whose ticket is done says \`fixed @ <sha>\` once the fix is checked, or names a new ticket`);
    // A stage the registry already passed stood on its own gates when it moved; ticking it now only repairs todo.md.
    const passed = RUN_ORDER.includes(entry.status) && index < openStage(entry.status);
    const failed = !again && !passed && skipped === null ? STAGE_CHECKS[id]?.check({ repo, control, slug }) ?? [] : [];
    const never = !again && !passed && skipped === null && SKILLS_ENFORCED.has(id) ? stageSkills(control, slug, id).filter((name) => !skillLoads(control, slug).get(name)) : [];
    if (never.length) failed.unshift(`this run has not loaded ${never.join(', ')} since its last compaction, which stage ${id} follows: \`node ${path.join(ROOT, 'scripts', 'matt.mjs')} resolve <name> --slug ${slug}${runtime.stateDir ? ` --state-dir ${control}` : ''}\`, read the file it prints and follow it. A skill read in an earlier run of this session, or from memory, is not loaded`);
    if (failed.length) throw new Refusal(`stage ${id} is not finished: ${failed.join('; ')}`);
    // dry-run is a terminal label set after 6b; its stages tick without moving it.
    const moves = [];
    if (RUN_ORDER.includes(entry.status)) {
      const target = RUN_ORDER.indexOf(statusAfter(index));
      for (let at = RUN_ORDER.indexOf(entry.status) + 1; at <= target; at += 1) {
        const refused = statusGate(repo, control, slug, RUN_ORDER[at]);
        if (refused) throw new Refusal(`stage ${id} cannot be ticked: ${refused}`);
        moves.push(RUN_ORDER[at]);
      }
    }
    const nextStage = STAGES[index + 1];
    const latest = !again || index === (first ? firstIndex : STAGES.length) - 1;
    const ledger = fs.readFileSync(ledgerFile, 'utf8');
    const parts = ledger.split(/^(?=## )/m);
    const nowAt = parts.findIndex((p) => p.startsWith('## NOW'));
    if (nowAt === -1) throw new Refusal(`runs/${slug}/ledger.md has no ## NOW section`);
    if (latest) {
      const stageLine = `- stage: ${nextStage ? `${nextStage.id} ${nextStage.name}` : 'done'}`;
      parts[nowAt] = /^- stage:.*$/m.test(parts[nowAt]) ? parts[nowAt].replace(/^- stage:.*$/m, stageLine) : parts[nowAt].replace(/^## NOW[^\n]*\n?/, (h) => `${h.endsWith('\n') ? h : `${h}\n`}${stageLine}\n`);
      // A closed run's `next:` still named a stage 8 step: at done it points at the hand-back, the one thing left to read.
      if (!nextStage) parts[nowAt] = parts[nowAt].replace(/^- next:.*$/m, `- next: nothing; the hand-back is runs/${slug}/handback.md`);
    }
    const nowChanged = parts.join('') !== ledger;
    if (again && !moves.length && !nowChanged) return { slug, ticked: id, registry: entry.status, next: first?.id ?? 'done', commit: 'nothing to commit' };
    const runRel = path.join('runs', slug);
    const writes = {};
    if (!again) {
      writes[path.join(runRel, 'todo.md')] = todoText.replace(new RegExp(`^- \\[ \\] ${id}(?=\\s|$)([^\\n]*)$`, 'm'), (_, rest) => `- [x] ${id}${rest}${skipped ? ` (skipped: ${skipped.trim()})` : ''}`);
    }
    if (moves.length) {
      entry.status = moves.at(-1);
      writes['runs.json'] = `${JSON.stringify(runs, null, 2)}\n`;
    }
    // A tick of a stage the registry already passed only repairs bookkeeping; runAge does not count it as activity.
    const catchUp = !moves.length && RUN_ORDER.includes(entry.status) && index < openStage(entry.status);
    const what = `${catchUp ? 'catch-up ' : ''}${again ? 're-ticked' : skipped ? `skipped: ${skipped.trim()}` : 'done'}${moves.length ? `; status ${moves.join(' → ')}` : ''}`;
    writes[path.join(runRel, 'ledger.md')] = withEvent(parts.join(''), id, what);
    const sha = writeAndCommit(repo, control, `[${slug}] tick ${id}: ${what}`, writes, { owner: 'registry' });
    return { slug, ticked: id, registry: entry.status, next: again ? (first?.id ?? 'done') : (nextStage?.id ?? 'done'), commit: sha, finished: moves.at(-1) === 'done' };
  }));
  // A done run holds no worktree: its branch keeps every commit, and a held lease is a pool slot nothing reuses.
  // Returned after the locks: worktreeReturn takes `worktrees` then `control`, the order worktreeGet takes them.
  const { finished, ...out } = result;
  // The run is done and committed by now, so a return that fails is reported, never thrown: a retry would only hear "done".
  if (finished && readJson(path.join(control, 'runs', slug, 'worktrees.json')).run?.state === 'active') {
    try {
      out.worktree = worktreeReturn(repo, slug);
    } catch (error) {
      out.worktree = `not returned: ${error.message.split('\n')[0]}; fix that, then \`goal.mjs worktree return ${slug}\``;
    }
  }
  return out;
}

export function init(repo, slug, objective, { agent = null, harness = null, workerModel = null, noHelpers = false, mode = null } = {}) {
  assertSlug(slug);
  // BOOTSTRAP.md stage 0: the guard releases a session by `agent`, and a run with neither names nobody who ran it.
  for (const [flag, value] of [['--agent', agent], ['--harness', harness]]) {
    if (typeof value !== 'string' || !value.trim()) throw new UsageError(`init needs ${flag}: \`goal.mjs init <slug> "<objective>" --agent <this session's id> --harness <harness name>\``);
  }
  assertAgentId(agent);
  // One line: the objective is written into ledger.md and bugs.md, where a `## NOW` on a line of its own is read as the run's state.
  // Folded, never refused: `slug` takes a multi-paragraph objective, and the run it named must still register.
  objective = String(objective ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim();
  if (BACKLOG.test(objective)) throw new Refusal(`"${objective}" is a backlog, not one run: snapshot the issue ids and split them into bounded batches, each its own /to-auto run, or hand the backlog to to-orc (BOOTSTRAP.md step 5)`);
  // The hand-back mode is config, read by `next`, never inferred from the objective's prose (CLOSE.md stage 9).
  mode ??= runtime.targetBranch ? 'supervisor' : 'branch';
  if (!MODES.includes(mode)) throw new UsageError(`--mode is one of ${MODES.join(', ')}, got ${mode}`);
  if (mode === 'supervisor' && !runtime.targetBranch) throw new UsageError('--mode supervisor needs --target-branch <name> (saved by `goal.mjs supervise`)');
  // Only a --target-branch given to this call conflicts: the target `supervise` saved is a default, and --mode overrides it.
  if (mode !== 'supervisor' && runtime.targetBranch && !runtime.targetSaved) throw new UsageError(`--target-branch ${runtime.targetBranch} is supervisor mode, not ${mode}`);
  const control = requireControl(repo);
  const target = mode === 'supervisor' ? runtime.targetBranch : defaultBranch(workspaceOf(repo, control));
  const runDir = path.join(control, 'runs', slug);
  const files = {
    'todo.md': `# to-auto todo: ${objective}\n\n## Stages\n${STAGES.map((s) => `- [ ] ${s.id} ${s.name}`).join('\n')}\n\n## Tickets (stage 7)\n`,
    'ledger.md': `# to-auto: ${objective}\n\n## NOW\n- stage: 0 register\n- next: finish BOOTSTRAP.md stage 0\n\n## Events\n`,
    'log.md': `# Decisions: ${objective}\n\n`,
    'bugs.md': `# Bugs noticed in flight: ${objective}\n\n`,
  };
  // The registration and the run's files land in one commit, so a crash never leaves a registered run with no todo.md.
  return withLock(repo, 'registry', () => {
    // Checked under the lock: a concurrent init of the same slug that got here first has written todo.md by now.
    if (fs.existsSync(path.join(runDir, 'STOP'))) throw new Error(`${slug} is stopped; fix the cause, then \`goal.mjs resume ${slug}\``);
    if (fs.existsSync(path.join(runDir, 'todo.md'))) throw new Error(`runs/${slug}/ already exists; resume it with \`goal.mjs next ${slug}\``);
    refuseUncommittedSoleEdits(control, ['runs.json']);
    const runs = readRegistry(control);
    const prior = runs.find((r) => r.slug === slug);
    // Registered with no todo.md: an init from before this one commit was cut off between its two; this init finishes it
    // and owns it, so the entry takes this call's objective, start time, agent and models (run_id is kept).
    if (prior && prior.status !== 'bootstrapping') throw new Error(`${slug} is already registered in runs.json`);
    const fresh = { slug, objective, started: new Date().toISOString(), status: 'bootstrapping', agent, harness, workerModel: workerModel ?? null, helpers: noHelpers ? 'none' : (workerModel ? 'named' : null), mode, target, scripts: scriptsPin() };
    const runId = prior?.run_id ?? runs.reduce((max, r) => Math.max(max, r.run_id ?? 0), 0) + 1;
    if (prior) Object.assign(prior, fresh, { run_id: runId });
    else runs.push({ slug, objective, run_id: runId, ...fresh });
    const writes = { 'runs.json': `${JSON.stringify(runs, null, 2)}\n` };
    const what = prior ? `start run ${runId} (registered earlier)` : `register run ${runId} and start`;
    for (const [name, text] of Object.entries(files)) writes[path.join('runs', slug, name)] = text;
    fs.mkdirSync(runDir, { recursive: true });
    return writeAndCommit(repo, control, `[${slug}] ${what}`, writes, { owner: 'registry' });
  });
}

/**
 * Accept the scripts as they are now for a run that pinned older ones (SCRIPTS_MOVED): after reading what changed
 * (`git -C ROOT log <old>..<new>` and to-auto/CHANGELOG.md), record the new pin and say so in the ledger, one commit.
 */
export function pin(repo, slug) {
  assertSlug(slug);
  const control = requireControl(repo);
  return withLock(repo, 'registry', () => withLock(repo, 'control', () => {
    refuseUncommittedSoleEdits(control, ['runs.json']);
    const runs = readRegistry(control);
    const entry = runs.find((r) => r.slug === slug);
    if (!entry) throw new Refusal(`no run ${slug} in runs.json`);
    const now = scriptsPin();
    if (entry.scripts?.sha256 === now.sha256) return `${slug} already runs the current scripts`;
    const from = entry.scripts?.commit?.slice(0, 12) ?? 'unpinned';
    entry.scripts = now;
    const writes = { 'runs.json': `${JSON.stringify(runs, null, 2)}\n` };
    const ledger = path.join('runs', slug, 'ledger.md');
    if (fs.existsSync(path.join(control, ledger))) writes[ledger] = withEvent(fs.readFileSync(path.join(control, ledger), 'utf8'), 'pin', `scripts ${from} → ${now.commit?.slice(0, 12) ?? '?'}`);
    writeAndCommit(repo, control, `[${slug}] pin scripts ${from} → ${now.commit?.slice(0, 12) ?? '?'}`, writes, { owner: 'registry' });
    return `${slug} now runs scripts ${now.commit ?? now.sha256}`;
  }));
}

const HELPER_ID = /^[\w.-]{1,80}$/;

/** Every helper the run dispatched, from its ledger events: `[helper] start <id> <role>` and `[helper] return <id> <role> …`. */
function helperRecords(control, slug) {
  const out = new Map();
  for (const line of runText(control, slug, 'ledger.md').split('\n')) {
    const m = line.match(/^- (\d\d:\d\d) \[helper\] (start|return) (\S+) (\S+)(?: model (\S+))?/);
    if (!m) continue;
    if (m[2] === 'start') out.set(m[3], { id: m[3], role: m[4], started: m[1] });
    else if (out.has(m[3])) Object.assign(out.get(m[3]), { returned: m[1], model: m[5] ?? null });
  }
  return [...out.values()];
}

/** The limits NOW `budgets:` states, null where it states none. The run's own clock, not a `per-ticket wall-clock`; a logged raise (`8h -> 12h`) replaces the first value. */
function budgetLimits(control, slug) {
  const text = nowField(control, slug, 'budgets');
  const clock = [...text.matchAll(/(per-ticket\s+)?\bwall-clock\s*[:=]?\s*(\d+(?:\.\d+)?)\s*h\b(?:\s*(?:->|→)\s*(\d+(?:\.\d+)?)\s*h\b)?/g)].filter((m) => !m[1]).at(-1);
  const agents = text.match(/\b(?:max_agents|agents)\s*[:=]?\s*(\d+)|\b(\d+)\s+agents\b/);
  return { concurrent: concurrencyCap(control, slug), agents: agents ? Number(agents[1] ?? agents[2]) : null, hours: clock ? Number(clock[3] ?? clock[2]) : null };
}
const BUDGET_DEFAULTS = { concurrent: 3, agents: 40, hours: 8 };

/**
 * A helper agent's two ends, on record: `start` before the dispatch (it counts the agent against max_agents and keeps the
 * prompt), `return` after it (it keeps the final message and the model that ran). A driver kept private scripts that
 * parsed its harness's transcripts to do this, carried from run to run, and the count of agents used was typed from memory.
 */
export function helper(repo, slug, verb, id, { role = null, model = null, final = null, brief = null } = {}) {
  assertSlug(slug);
  if (!HELPER_ID.test(id ?? '')) throw new UsageError('a helper id is one word: letters, digits, `.`, `_`, `-`');
  if (model !== null && !/^\S+$/.test(model)) throw new UsageError('a model is one word');
  const control = requireControl(repo);
  const entry = readRegistry(control).find((r) => r.slug === slug);
  if (!entry) throw new Refusal(`no run ${slug} in runs.json`);
  // Read before the lock, so a slow stdin holds up no other ledger writer.
  const from = verb === 'start' ? brief : final;
  const input = from === null ? null : from === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(path.resolve(from), 'utf8');
  // The checks and the record in one locked step: two starts at once cannot both take the last slot or one id.
  return withLock(repo, 'control', () => helperLocked(repo, slug, verb, id, { role, model, entry, control, input }));
}

function helperLocked(repo, slug, verb, id, { role, model, entry, control, input }) {
  const all = helperRecords(control, slug);
  const known = all.find((h) => h.id === id);
  const keep = (rel, what) => {
    const text = input;
    if (!text.trim()) throw new Refusal(`${what} is empty`);
    fs.mkdirSync(path.dirname(path.join(control, rel)), { recursive: true });
    writeAndCommit(repo, control, `[${slug}] helper ${id} ${what}`, { [rel]: text.endsWith('\n') ? text : `${text}\n` });
    return rel;
  };
  if (verb === 'start') {
    if (!/^[a-z][a-z0-9-]{0,40}$/.test(role ?? '')) throw new UsageError(`bad role: ${role}`);
    // BOOTSTRAP.md: `--no-helpers` records that none ran.
    if (entry.helpers === 'none') throw new Refusal(`${slug} was registered with --no-helpers, so no ${role} helper may run; do the work in this session`);
    if (known) throw new Refusal(`helper ${id} is already on record (${known.role}); a second dispatch takes a new id`);
    const cap = budgetLimits(control, slug).agents;
    if (cap !== null && all.length >= cap) throw new Refusal(`${slug} has dispatched ${all.length} helpers, its whole max_agents budget of ${cap} (NOW budgets:): finish what is running and \`goal.mjs stop ${slug} "budget: max_agents"\` (PIPELINE.md § Budgets), or log a raise with its source`);
    const prompt = input === null ? null : keep(path.join('runs', slug, 'notes', `dispatch-${id}.txt`), 'prompt');
    return event(repo, slug, 'helper', `start ${id} ${role}${prompt ? ` ← ${prompt}` : ''}`);
  }
  if (!known) throw new Refusal(`helper ${id} was never started in ${slug}: \`goal.mjs helper start ${slug} <role> ${id}\` comes before the dispatch`);
  if (known.returned) throw new Refusal(`helper ${id} already returned at ${known.returned}`);
  const note = input === null ? null : keep(path.join('runs', slug, 'notes', `${known.role}-${id}.md`), 'final message');
  return event(repo, slug, 'helper', `return ${id} ${known.role}${model ? ` model ${model}` : ''}${note ? ` → ${note}` : ''}`);
}

/**
 * Where the run resumes (`resumePoint`), plus the registry's hand-back `mode`, `target` and helper restriction, and
 * `warnings` for what `check` would flag that the orchestrator must act on: SCRIPTS_MOVED, TARGET_DIVERGED, TICKET_IDLE.
 * `skills_to_load` names the stage's skills this run has not loaded since its last compaction (`matt.mjs resolve <name> --slug`).
 * `budget` is what the run has used (its clock since `started`, the helpers it dispatched); `base` and `stacked_on` say what
 * the run branch was cut from, and the run whose unmerged branch that was.
 * `grants`, `guarded_changes`, `dismissed_bugs` and `replanned` (tickets whose criteria changed between two dispatches) are for the hand-back (CLOSE.md stage 9).
 */
export function next(control, slug) {
  const at = resumePoint(control, slug);
  const entry = readRegistry(control).find((r) => r.slug === slug);
  if (!entry) return at;
  const warnings = runWarnings(control, entry, { now: Date.now() });
  const changes = guardedChanges(control, entry);
  const bugsFile = path.join(control, 'runs', slug, 'bugs.md');
  const dismissed = fs.existsSync(bugsFile) ? dismissedBugs(fs.readFileSync(bugsFile, 'utf8')) : [];
  const issues = path.join(control, 'tracker', slug, 'issues');
  const replanned = fs.existsSync(issues) ? [...readTickets(issues).tickets].flatMap(([id, t]) => fs.readFileSync(t.file, 'utf8').split('\n').filter((l) => l.startsWith('**Re-planned:** ')).map((l) => ({ id, change: l.slice(16) }))) : [];
  const checks = at.stage ? STAGE_CHECKS[at.stage]?.says : null;
  const loads = skillLoads(control, slug);
  const toLoad = at.stage ? stageSkills(control, slug, at.stage).filter((name) => !loads.get(name)) : [];
  // What is used is computed here, never typed into NOW: a run's hand-kept clock read 2h30 at 1h19.
  const helpers = helperRecords(control, slug);
  const out = helpers.filter((h) => !h.returned).map((h) => `${h.id} (${h.role}, since ${h.started})`);
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(entry.started)) / 60000));
  const budget = { wall_clock_used: `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}`, agents_used: helpers.length, ...(out.length && { helpers_out: out }) };
  const tree = readJson(path.join(control, 'runs', slug, 'worktrees.json')).run ?? {};
  const parent = tree.parent ? readRegistry(control).find((r) => r.slug === tree.parent) : null;
  return { ...at, registered: true, ...(checks && { tick_checks: checks }), ...(toLoad.length && { skills_to_load: toLoad }), mode: runMode(control, entry), target: entry.target ?? runBranch(control, entry), ...(entry.helpers && { helpers: entry.helpers }), budget, ...(tree.base && { base: tree.baseRef ? `${tree.baseRef} @ ${tree.base.slice(0, 12)}` : tree.base }), ...(tree.parent && { stacked_on: { run: tree.parent, status: parent?.status ?? 'unknown', branch: `goal/${tree.parent}` } }), ...(at.tickets?.['in-flight']?.length && { in_flight: flightRows(control, slug) }), ...(entry.grants?.length && { grants: entry.grants }), ...(changes.length && { guarded_changes: changes }), ...(dismissed.length && { dismissed_bugs: dismissed }), ...(replanned.length && { replanned }), ...(warnings.length && { warnings }) };
}

const HANDBACK_END = '<!-- end of what goal.mjs wrote; the orchestrator adds its judgment below this line, never above it -->';

/**
 * The hand-back as the run's state has it (CLOSE.md stage 9), so the one document the owner reads is not prose composed
 * from memory: a run's hand-back was one free-text line that left out its own pushes and the words its grant stood on.
 */
export function handbackText(repo, control, slug) {
  const entry = readRegistry(control).find((r) => r.slug === slug);
  if (!entry) throw new Refusal(`no run ${slug} in runs.json`);
  const at = next(control, slug);
  const record = readJson(path.join(control, 'runs', slug, 'worktrees.json')).run ?? {};
  const verdictFile = readJson(path.join(control, 'runs', slug, 'final-verdict.json'));
  const issues = path.join(control, 'tracker', slug, 'issues');
  const tickets = fs.existsSync(issues) ? [...readTickets(issues).tickets] : [];
  const lines = (title, rows) => [`## ${title}`, ...(rows.length ? rows.map((r) => `- ${r}`) : ['- none']), ''];
  const ledger = runText(control, slug, 'ledger.md').split('\n');
  const events = (tag) => ledger.filter((l) => new RegExp(`^- \\d\\d:\\d\\d \\[${tag}\\] `).test(l)).map((l) => l.slice(2));
  const effects = [];
  for (const agent of [...(entry.priorAgents ?? []), entry.agent].filter(Boolean)) {
    let lines = [];
    try { lines = fs.readFileSync(path.join(sessionsDir(), `${agent}.effects.jsonl`), 'utf8').split('\n').filter(Boolean); } catch { /* this session's guard allowed none */ }
    for (const line of lines) {
      try {
        const e = JSON.parse(line);
        // A line from another run of the session (or another repository's) is not this run's; old lines name no run.
        if (e.runs && (!e.runs.includes(slug) || (e.state && path.resolve(e.state) !== path.resolve(control)))) continue;
        effects.push(`${e.at} ${e.targets.join(', ')}: \`${e.command}\``);
      } catch { /* a torn line is no effect */ }
    }
  }
  const bugs = bugEntries(runText(control, slug, 'bugs.md'));
  return [
    `# Hand-back: ${entry.objective}`, '',
    `- mode: ${at.mode}   branch: ${record.branch ?? at.target ?? '?'}   base: ${record.base ?? '?'}   review_base: ${nowReviewBase(control, slug) ?? '?'}`,
    ...(at.stacked_on ? [`- stacked on run ${at.stacked_on.run} (${at.stacked_on.status}): ${at.stacked_on.branch} merges before this branch`] : []),
    `- used: ${at.budget.wall_clock_used} wall-clock, ${at.budget.agents_used} helpers (${helperSummary(control, slug)})`,
    `- verdict: ${verdictFile.verdict ?? 'none'} @ ${String(verdictFile.review_head ?? '').slice(0, 12) || '?'} (runs/${slug}/final-verdict.json)`, '',
    ...lines('Guarded files changed (kind, grant, the owner\'s quoted words)', (at.guarded_changes ?? []).map((c) => `${c.path} (${c.kind}): ${c.grant === 'none' ? 'NO GRANT' : `"${c.quote ?? ''}" (${c.grant})`}`)),
    ...lines('Grants (the owner judges whether the words mean this)', (entry.grants ?? []).map((g) => `${g.paths.join(', ')}: "${g.quote ?? g.source}" (${g.source})`)),
    ...lines('Pushes and PR writes the guard allowed', effects),
    ...lines('Tickets not done', tickets.filter(([, t]) => t.status !== 'done').map(([id, t]) => `${id} ${t.status}${t.reason ? `: ${t.reason}` : ''}`)),
    ...lines('Re-planned tickets', (at.replanned ?? []).map((r) => `${r.id}: ${r.change}`)),
    ...lines('Waived criteria', tickets.flatMap(([id, t]) => fs.readFileSync(t.file, 'utf8').split('\n').filter((l) => l.startsWith('**Waived:** ')).map((l) => `${id}: ${l.slice(12)}`))),
    ...lines('Blockers (bugs.md)', bugs.filter((e) => /\bblocker\b/i.test(e)).map((e) => e.split('\n')[0].trim().slice(0, 200))),
    ...lines('Bug entries closed as not a bug', (at.dismissed_bugs ?? []).map((d) => `${d.entry}: ${d.reason}`)),
    ...lines('Gates the owner\'s environment added', events('gate')),
    ...lines('Owner side tasks during the run', events('side')),
    HANDBACK_END, '',
  ].join('\n');
}

/** `implementer ×4 [model-a], reviewer ×1 (1 never returned)`: the helpers a run dispatched, by role, with the models that ran. */
function helperSummary(control, slug) {
  const roles = new Map();
  for (const h of helperRecords(control, slug)) roles.set(h.role, [...(roles.get(h.role) ?? []), h]);
  return [...roles].map(([role, hs]) => {
    const models = [...new Set(hs.map((h) => h.model).filter(Boolean))];
    const open = hs.filter((h) => !h.returned).length;
    return `${role} ×${hs.length}${models.length ? ` [${models.join(', ')}]` : ''}${open ? ` (${open} never returned)` : ''}`;
  }).join(', ') || 'none';
}

/** Write (or refresh) runs/<slug>/handback.md and commit it; whatever the orchestrator wrote below the end line is kept. */
export function handback(repo, slug) {
  assertSlug(slug);
  const control = requireControl(repo);
  const rel = path.join('runs', slug, 'handback.md');
  const old = runText(control, slug, 'handback.md');
  const notes = old.includes(HANDBACK_END) ? old.slice(old.indexOf(HANDBACK_END) + HANDBACK_END.length).replace(/^\n+/, '') : '';
  const sha = writeAndCommit(repo, control, `[${slug}] hand-back written`, { [rel]: `${handbackText(repo, control, slug)}${notes}` });
  return { handback: path.join(control, rel), commit: sha };
}

/** The hand-back mode: the registry's, or for a run from before it was recorded, supervisor when supervise saved a target. */
/**
 * The branch a run integrates on: a --target-branch given to this call, else the run's own registry entry (a supervisor
 * run's target, else goal/<slug>). The plane-wide target `supervise` saved is never enough alone: it would move every
 * branch-mode run of the repo onto it.
 */
function runBranchOf(control, slug) {
  if (runtime.targetBranch && !runtime.targetSaved) return runtime.targetBranch;
  const entry = readRegistry(control).find((r) => r.slug === slug);
  if (entry && runMode(control, entry) === 'supervisor') return entry.target ?? runtime.targetBranch;
  return entry || !runtime.targetBranch ? `goal/${slug}` : runtime.targetBranch;
}

function runMode(control, entry) {
  return entry.mode ?? (readJson(path.join(control, 'supervisor.json')).targetBranch ? 'supervisor' : 'branch');
}

function resumePoint(control, slug) {
  assertSlug(slug);
  const runDir = path.join(control, 'runs', slug);
  if (fs.existsSync(path.join(runDir, 'STOP'))) {
    return { slug, stop: true, reason: `runs/${slug}/STOP: ${fs.readFileSync(path.join(runDir, 'STOP'), 'utf8').trim() || 'no reason given'}` };
  }
  const ahead = stageProblems(control, slug).filter((p) => p.code === 'NOW_AHEAD');
  if (ahead.length) return { slug, blocked: true, problems: ahead, reason: `${ahead[0].message}; set NOW back to the stage the run really reached, or stop the run` };
  if (!fs.existsSync(runDir)) return resumeAt(slug, STAGES[0], 'no run directory yet: start BOOTSTRAP.md at 00 and touch nothing in the repo (no worktree, branch, PR, tracker write or helper agent) until init registers the run');
  const todoFile = path.join(runDir, 'todo.md');
  if (!fs.existsSync(todoFile)) return resumeAt(slug, STAGES[0], 'todo.md missing; stage 00 is idempotent');
  const tickedById = parseTodo(fs.readFileSync(todoFile, 'utf8'));
  const missingLines = STAGES.filter((s) => !tickedById.has(s.id)).map((s) => s.id);
  if (missingLines.length) return { slug, malformed: true, reason: `todo.md has no line for stage(s) ${missingLines.join(', ')}; restore the lines \`goal.mjs init\` writes` };
  // At stage 7 the tracker, not NOW's free-text `next:` line, says which tickets are in flight (LEDGER.md re-entry step 4).
  const at = (s, reason) => (s.id === '7' ? { ...resumeAt(slug, s, reason), tickets: ticketsByStatus(control, slug) } : resumeAt(slug, s, reason));
  const drift = todoDrift(control, slug);
  if (drift?.code === 'TODO_AHEAD') return { slug, blocked: true, problems: [drift], reason: drift.message };
  if (drift) return at(drift.at, drift.message);
  for (const s of STAGES) {
    if (!tickedById.get(s.id)) return at(s, 'first unticked stage');
    if (s.artifact && !fs.existsSync(path.join(runDir, s.artifact))) return at(s, `ticked, but runs/${slug}/${s.artifact} is missing`);
  }
  return { slug, done: true, reason: 'every stage ticked and every stage artifact present' };
}

/** Ticket ids by tracker status (`{ 'in-flight': ['07'], done: [...] }`); null before the run has a tracker. */
function ticketsByStatus(control, slug) {
  const issues = path.join(control, 'tracker', slug, 'issues');
  if (!fs.existsSync(issues)) return null;
  const byStatus = {};
  for (const [id, t] of readTickets(issues).tickets) (byStatus[t.status ?? 'malformed'] ??= []).push(id);
  // A number two files share is one ticket nobody can move: shown, never dropped.
  for (const d of ticketFiles(issues).duplicates) (byStatus.malformed ??= []).push(`${d.id} (${path.basename(d.file)}: ${d.problems[0]})`);
  return byStatus;
}

// --------------------------------------------------------------- check

// The registry status a run must have reached before NOW may name a stage. `tick` writes the NOW stage line and the
// registry together, so NOW running ahead means a hand edit: the run left the pipeline (the stage-7-at-bootstrapping incident).
const STAGE_FLOOR = {
  bootstrapping: ['00', '0', '0a', '0b', '0c'],
  planning: ['0d', '1', '2', '3', '4', '4b', '5', '5b'],
  specced: ['6', '6b'],
  building: ['7'],
  reviewing: ['8', '9', '10'],
  done: ['done'],
};
const FLOOR_OF = new Map(Object.entries(STAGE_FLOOR).flatMap(([status, ids]) => ids.map((id) => [id, status])));
const TERMINAL = new Set(['done', 'dry-run']);

/**
 * todo.md out of step with the registry, read-only; null when in step, or for a terminal, stopped or unknown run.
 * `behind`: the first unticked stage `from` is before `at`, the first stage the registry status leaves open. A registry
 * step stands on its evidence, so the missing ticks are a stale todo.md (a hand edit, or a run from before `tick`).
 * `ahead`: todo.md is ticked through `last`, whose next stage needs registry `needs`: a hand tick that skipped the
 * registry move and its gate, so `next` must not resume past it.
 */
function todoDrift(control, slug) {
  const status = readRegistry(control).find((r) => r.slug === slug)?.status;
  const todo = path.join(control, 'runs', slug, 'todo.md');
  if (!RUN_ORDER.includes(status) || status === 'done' || !fs.existsSync(todo)) return null;
  const ticked = parseTodo(fs.readFileSync(todo, 'utf8'));
  const from = STAGES.findIndex((s) => ticked.get(s.id) === false);
  const at = openStage(status);
  if (from !== -1 && from < at) {
    return { code: 'TODO_BEHIND', message: `registry is ${status} but todo.md is unticked from stage ${STAGES[from].id}; \`next\` resumes at ${STAGES[at].id}, so \`goal.mjs tick ${slug} <stage>\` each finished stage in order`, at: STAGES[at] };
  }
  const end = from === -1 ? STAGES.length : from;
  const needs = statusAfter(end - 1);
  if (end > 0 && RUN_ORDER.indexOf(needs) > RUN_ORDER.indexOf(status)) {
    return { code: 'TODO_AHEAD', message: `todo.md is ticked through stage ${STAGES[end - 1].id}, which needs registry ${needs}, but the registry is ${status}; \`goal.mjs tick ${slug} ${STAGES[end - 1].id}\` makes the move on its evidence` };
  }
  return null;
}

/** The stage id NOW names (`- stage: 7 build …` → `7`), null when there is no stage line. */
export function nowStage(ledgerText) {
  const block = ledgerText.split(/^## /m).find((s) => s.startsWith('NOW'));
  return block?.match(/^- stage:\s*(\S+)/m)?.[1] ?? null;
}

/** NOW_AHEAD / NOW_MALFORMED for a registered run that is neither terminal nor stopped (`resume` brings it back under check); [] otherwise. Read-only. */
function stageProblems(control, slug) {
  const entry = readRegistry(control).find((r) => r.slug === slug);
  if (!entry || TERMINAL.has(entry.status) || entry.status === 'stopped') return [];
  const ledger = path.join(control, 'runs', slug, 'ledger.md');
  const stage = fs.existsSync(ledger) ? nowStage(fs.readFileSync(ledger, 'utf8')) : null;
  if (!stage || !FLOOR_OF.has(stage)) return [{ code: 'NOW_MALFORMED', message: `NOW names ${stage ? `unknown stage ${stage}` : 'no stage'}; write \`- stage: <id> <name>\` with a stage id from todo.md` }];
  const floor = FLOOR_OF.get(stage);
  if (RUN_ORDER.indexOf(entry.status) < RUN_ORDER.indexOf(floor)) {
    return [{ code: 'NOW_AHEAD', message: `NOW stage ${stage} needs registry ${floor}, but the registry is ${entry.status}` }];
  }
  return [];
}

/**
 * The run's own control-plane commits, newest first: subject `[<slug>] …`. `--grep` matches the whole message, so a commit
 * whose body only names the run is filtered out here. Throws when git cannot read the control plane, so a broken history
 * surfaces as RUN_UNCHECKABLE instead of a run that is never STALE.
 */
function runCommits(control, slug) {
  const log = spawnSync('git', ['-C', control, 'log', '--format=%H %ct %s', '-F', `--grep=[${slug}] `], { encoding: 'utf8' });
  if (log.status !== 0) throw new Error(`git log in ${control} failed: ${log.stderr.trim()}`);
  return log.stdout.split('\n')
    .map((l) => l.match(/^(\S+) (\d+) (.*)$/))
    .filter((m) => m?.[3].startsWith(`[${slug}] `))
    .map(([, sha, ct, subject]) => ({ sha, ct: Number(ct), subject }));
}

/**
 * Seconds since the run's last control-plane commit (`[<slug>] …`: tick, event, ticket, receipt), or since it was registered
 * when it has none; null when neither is known. A catch-up tick is bookkeeping, not progress, so ticking an abandoned run's
 * finished stages never hides it from STALE.
 */
function runAge(control, entry, now) {
  const catchUp = new RegExp(`^\\[${entry.slug}\\] tick \\S+: catch-up `); // slugs are [a-z0-9-]
  const last = runCommits(control, entry.slug).find((c) => !catchUp.test(c.subject));
  const at = last ? last.ct : Date.parse(entry.started) / 1000;
  if (!Number.isFinite(at)) throw new Error(`${entry.slug} has no start time and no commit of its own, so its age is unknown`);
  return now / 1000 - at;
}

/**
 * One run's health, read-only: NOW ahead of the registry, a malformed NOW, todo.md behind or ahead of the registry, or no goal.mjs commit for
 * `staleHours` while the run is still active. Stopped runs are parked on purpose, so they report nothing until `resume`.
 */
export function checkRun(control, slug, { staleHours = 2, idleMinutes = TICKET_IDLE_MINUTES, now = Date.now() } = {}) {
  const entry = readRegistry(control).find((r) => r.slug === slug);
  if (!entry) throw new Error(`no run ${slug} in runs.json`);
  const ledger = path.join(control, 'runs', slug, 'ledger.md');
  const problems = stageProblems(control, slug);
  const drift = todoDrift(control, slug);
  if (drift) problems.push({ code: drift.code, message: drift.message });
  if (!TERMINAL.has(entry.status) && entry.status !== 'stopped') {
    const age = runAge(control, entry, now);
    if (age > staleHours * 3600) {
      const owner = entry.agent ? `${entry.harness ?? 'unknown harness'} session ${entry.agent}` : 'no session';
      problems.push({ code: 'STALE', message: `no goal.mjs commit for ${(age / 3600).toFixed(1)}h while ${entry.status} (limit ${staleHours}h); its owner (${owner}) is not moving it: resume it there, \`goal.mjs adopt ${slug} --agent <id> --harness <name>\` from a live session, or \`goal.mjs stop ${slug} <reason>\`` });
    }
    problems.push(...runWarnings(control, entry, { now, idleMinutes }));
  }
  return { slug, ok: !problems.length, registry: entry.status, nowStage: fs.existsSync(ledger) ? nowStage(fs.readFileSync(ledger, 'utf8')) : null, problems };
}

/** What an active run must act on beyond its own bookkeeping: SCRIPTS_MOVED, TARGET_DIVERGED, TICKET_IDLE, STATUS_COPY. Read-only. */
function runWarnings(control, entry, { now, idleMinutes = TICKET_IDLE_MINUTES }) {
  if (TERMINAL.has(entry.status) || entry.status === 'stopped') return [];
  const out = [];
  const pinned = scriptsMoved(entry);
  if (pinned) out.push(pinned);
  const diverged = targetDrift(control, entry);
  if (diverged) out.push({ code: diverged.code, message: diverged.message });
  out.push(...ticketProblems(control, entry, now, idleMinutes));
  try {
    for (const h of fs.existsSync(path.join(control, 'tracker', entry.slug, 'issues')) ? frontier(control, entry.slug).held ?? [] : []) out.push({ code: 'TICKET_HELD', message: `ticket ${h.id} is held off the frontier: ${h.problems.join('; ')}` });
  } catch { /* an unreadable tracker is frontier's own report */ }
  const { hours } = budgetLimits(control, entry.slug);
  const ran = (now - Date.parse(entry.started)) / 3600000;
  if (hours && ran > Number(hours)) out.push({ code: 'BUDGET_SPENT', message: `${ran.toFixed(1)}h since the run started, past its wall-clock budget of ${hours}h (NOW budgets:): wrap up as references/run-budget.md says, or log a raise with its source; the orchestrator never raises a budget on its own judgment` });
  return out;
}

const currentPin = (() => { let pinned = null; return () => (pinned ??= scriptsPin()); })();

/** SCRIPTS_MOVED when the scripts in ROOT are not the bytes the run pinned at init; null for a run from before pins. */
function scriptsMoved(entry) {
  if (!entry.scripts?.sha256) return null;
  const now = currentPin();
  if (now.sha256 === entry.scripts.sha256) return null;
  const range = entry.scripts.commit && now.commit && entry.scripts.commit !== now.commit ? `\`git -C ${ROOT} log --oneline ${entry.scripts.commit.slice(0, 12)}..${now.commit.slice(0, 12)}\`` : `\`git -C ${ROOT} diff\` (uncommitted edits)`;
  return { code: 'SCRIPTS_MOVED', message: `the to-auto scripts changed under this run since it pinned them: read ${range} and to-auto/CHANGELOG.md, then \`goal.mjs pin ${entry.slug}\` to run on them, or \`goal.mjs stop ${entry.slug} <reason>\`` };
}

/** The branch a run's work merges into: origin's default branch when it exists locally, else main or master, else origin's. */
function defaultBranch(workspace) {
  const has = (ref) => spawnSync('git', ['-C', workspace, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).status === 0;
  const remote = spawnSync('git', ['-C', workspace, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], { encoding: 'utf8' }).stdout?.trim();
  const local = remote?.replace(/^origin\//, '');
  for (const name of [local, 'main', 'master']) if (name && has(`refs/heads/${name}`)) return name;
  return remote || null;
}

/**
 * TARGET_DIVERGED: the branch the run merges into has moved since the run branch left it, and changed files the run has
 * changed or an open ticket claims, so the run is building on a design its target may have dropped. Merging the target into
 * the run branch moves the merge base and clears it. Supervisor mode (commits land on the target itself) never diverges.
 */
function targetDrift(control, entry) {
  const record = readJson(path.join(control, 'runs', entry.slug, 'worktrees.json')).run;
  const ws = readJson(path.join(control, 'workspace.json')).workspace;
  if (!record?.branch || record.backend === 'borrowed' || !ws || !fs.existsSync(ws)) return null;
  // A run from before `init` recorded its target: in supervisor mode the run branch is the target itself.
  const target = entry.target ?? (runMode(control, entry) === 'supervisor' ? record.branch : defaultBranch(ws));
  if (!target || target === record.branch) return null;
  const out = (args) => {
    const r = spawnSync('git', ['-C', ws, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 });
    return r.status === 0 ? r.stdout.trim() : null;
  };
  const base = out(['merge-base', record.branch, target]);
  if (!base) return null;
  const files = (args) => (out(['diff', '--name-only', '--no-renames', ...args]) ?? '').split('\n').filter(Boolean);
  const theirs = files([base, target]);
  if (!theirs.length) return null;
  const ours = new Set(files([base, record.branch]));
  const issues = path.join(control, 'tracker', entry.slug, 'issues');
  const claims = fs.existsSync(issues)
    ? [...readTickets(issues).tickets.values()].filter((t) => !['done', 'stuck'].includes(t.status)).flatMap((t) => [...t.claims.exclusive, ...t.claims['shared-regenerate']]).filter((c) => c !== 'none')
    : [];
  const hit = theirs.filter((f) => ours.has(f) || claims.some((c) => claimCovers(c, f)));
  if (!hit.length) return null;
  const behind = out(['rev-list', '--count', `${base}..${target}`]);
  return {
    code: 'TARGET_DIVERGED',
    files: hit,
    message: `${target} took ${behind} commit(s) since ${record.branch} left it at ${base.slice(0, 12)}, changing ${hit.length} file(s) this run changed or claims (${hit.slice(0, 5).join(', ')}${hit.length > 5 ? ', …' : ''}): merge ${target} into ${record.branch} in the run worktree (BUILD.md § Merge conflicts) and re-check the open tickets against it, or \`goal.mjs stop ${entry.slug} <reason>\`; \`take\` dispatches nothing until then`,
  };
}

/** Newest committer time (seconds) of `args` in `cwd`'s log, or 0. */
function lastCommitAt(cwd, args) {
  const r = spawnSync('git', ['-C', cwd, 'log', '-1', '--format=%ct', ...args], { encoding: 'utf8' });
  return r.status === 0 ? Number(r.stdout.trim()) || 0 : 0;
}

/** Newest mtime (seconds) of `dir` and the files one level below it, or 0. */
function newestMtime(dir) {
  let newest = 0;
  const visit = (p, depth) => {
    let st;
    try { st = fs.statSync(p); } catch { return; }
    newest = Math.max(newest, st.mtimeMs / 1000);
    if (st.isDirectory() && depth > 0) for (const name of fs.readdirSync(p)) visit(path.join(p, name), depth - 1);
  };
  visit(dir, 2);
  return newest;
}

/**
 * Per in-flight ticket of the local tracker: TICKET_IDLE when nothing shows a worker on it for `idleMinutes` (its branch's
 * commits, its status file, its to-orc run directory, its own control-plane commits, a `goal.mjs run` or `with-lock` in its
 * worktree), so a ticket a dead orchestrator left in flight is seen without waiting for the run to go STALE; STATUS_COPY
 * when the flight record carries a status line, since the tracker's **Status:** is the one ticket state.
 */
function ticketProblems(control, entry, now, idleMinutes) {
  const out = [];
  for (const f of flight(control, entry.slug, now)) {
    // An open ticket only: a finished ticket's flight record is history nobody resumes from.
    if (!['done', 'stuck'].includes(f.status) && fs.existsSync(f.record) && /^(\*\*Status:\*\*|status:)/im.test(fs.readFileSync(f.record, 'utf8'))) {
      out.push({ code: 'STATUS_COPY', message: `runs/${entry.slug}/tickets/${f.id}.status.md has a status line; the tracker's **Status:** (\`goal.mjs status\`) is the one ticket state, so the flight record keeps only heartbeat, slice, commit and suite lines` });
    }
    if (f.status !== 'in-flight' || f.idle <= idleMinutes * 60) continue;
    // A worker that returned is not a dead one: its receipt waits on the orchestrator, and killing or re-dispatching would redo finished work.
    const act = f.receipt === 'completed'
      ? `its committed receipt says completed: land it with \`goal.mjs merge ${entry.slug} ${f.id}\`, or send it back if a later dispatch superseded that receipt`
      : `if no worker owns it, kill any recorded pid and re-dispatch it (BUILD.md § Stuck detection), or \`goal.mjs status ${entry.slug} ${f.id} stuck -- <why>\``;
    out.push({ code: 'TICKET_IDLE', message: `ticket ${f.id} is in flight but nothing shows a worker on it for ${Math.round(f.idle / 60)}m (last sign: ${f.last}; limit ${idleMinutes}m): ${act}` });
  }
  return out;
}

/**
 * Every ticket of the local tracker with what shows a worker on it: the newest of its control-plane commits, its status
 * file, its branch's commits, its to-orc run directory and a `goal.mjs run` or `with-lock` in its worktree. Read-only.
 */
function flight(control, slug, now) {
  const issues = path.join(control, 'tracker', slug, 'issues');
  if (!fs.existsSync(issues)) return [];
  const info = readJson(path.join(control, 'workspace.json'));
  const ws = info.workspace;
  const records = readJson(path.join(control, 'runs', slug, 'worktrees.json'));
  // to-orc writes under the git dir of the repo `dispatch` was given (orcRunDir), which is the user's repo even when runs commit in a clone.
  const orcRepo = info.returnTo ?? ws;
  const common = orcRepo && fs.existsSync(orcRepo) ? spawnSync('git', ['-C', orcRepo, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' }).stdout?.trim() : null;
  return [...readTickets(issues).tickets].map(([id, t]) => {
    const record = path.join(control, 'runs', slug, 'tickets', `${id}.status.md`);
    if (t.status !== 'in-flight') return { id, status: t.status, record };
    const branch = records[`t${id}`]?.branch ?? `goal/${slug}-t${id}`;
    const wt = records[`t${id}`]?.state === 'active' ? records[`t${id}`].path : null;
    const signs = [
      ['a ticket commit', Math.max(lastCommitAt(control, ['--', path.relative(control, t.file), `:(glob)runs/${slug}/tickets/${id}.*`]), newestMtime(t.file))],
      [`a heartbeat in tickets/${id}.status.md`, fs.existsSync(record) ? newestMtime(record) : 0],
      [`a commit on ${branch}`, ws && fs.existsSync(ws) ? lastCommitAt(ws, [`refs/heads/${branch}`, '--']) : 0],
      ['to-orc status', common ? newestMtime(path.join(common, 'to-orc', slug, `t${id}`)) : 0],
      ['a goal.mjs run or with-lock in its worktree', liveSign(wt, now)],
    ];
    const [last, at] = signs.reduce((newest, sign) => (sign[1] > newest[1] ? sign : newest));
    const conclusion = receiptJson(committedText(control, path.join('runs', slug, 'tickets', `${id}.receipt.md`)) ?? '')?.conclusion;
    const receipt = typeof conclusion === 'string' ? conclusion : null;
    return { id, status: t.status, record, branch, last, idle: now / 1000 - at, live: Boolean(liveWriter(wt, { own: true })), receipt };
  });
}

/** One row per in-flight ticket for `next`: what last showed a worker on it and how long ago, whether a command of its is running, and its receipt's conclusion. */
export function flightRows(control, slug, now = Date.now()) {
  return flight(control, slug, now).filter((f) => f.status === 'in-flight').map((f) => ({ id: f.id, branch: f.branch, last_sign: f.last, idle_min: Math.round(f.idle / 60), live: f.live, receipt: f.receipt }));
}

/** Where the `goal.mjs run` and `with-lock` processes of `cwd`'s worktree mark themselves: its own git dir, so no worktree gets dirty and nothing is tracked. */
function liveDir(cwd) {
  const r = spawnSync('git', ['-C', cwd, 'rev-parse', '--absolute-git-dir'], { encoding: 'utf8' });
  return r.status === 0 ? path.join(r.stdout.trim(), 'goal-live') : null;
}

/**
 * A process's start time as `ps` prints it, '' when there is none: with the pid it names one process, even after the pid is
 * reused. null when `ps` itself could not start (fork pressure), which says nothing about the process.
 */
function startedAt(pid) {
  const r = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } });
  return r.error ? null : r.stdout.trim();
}

/** The marks in `dir`, each with whether the process that wrote it is still running. */
function liveMarks(dir) {
  return fs.readdirSync(dir).filter((name) => /^[1-9]\d*$/.test(name)).map((name) => {
    let wrote = null;
    try { wrote = fs.readFileSync(path.join(dir, name), 'utf8'); } catch { /* gone since the listing */ }
    const now = wrote ? startedAt(name) : '';
    return { file: path.join(dir, name), alive: Boolean(wrote) && (now === null || wrote === now) };
  });
}

/**
 * Run `fn` with this process marked as at work in `cwd`'s worktree. A validation command can run, or wait on a lock, past
 * the TICKET_IDLE limit with no commit and no heartbeat, so `check` reads the mark as a worker sign. A mark a killed
 * process left is cleared by the next one. Failing to mark never fails the command.
 */
export function markedLive(cwd, fn) {
  let mark = null;
  try {
    const dir = liveDir(cwd);
    fs.mkdirSync(dir, { recursive: true });
    for (const m of liveMarks(dir)) if (!m.alive) fs.rmSync(m.file, { force: true });
    // Renamed into place whole: a concurrent start that read it half-written would clear it as a dead mark.
    const self = startedAt(process.pid);
    if (!self) throw new Error('ps gave no start time');
    fs.writeFileSync(path.join(dir, `.${process.pid}.tmp`), self);
    fs.renameSync(path.join(dir, `.${process.pid}.tmp`), path.join(dir, String(process.pid)));
    mark = path.join(dir, String(process.pid));
    process.env.GOAL_LIVE_PIDS = [process.env.GOAL_LIVE_PIDS, process.pid].filter(Boolean).join(',');
  } catch { /* no git dir to write under, or no start time to write: the command runs unmarked */ }
  try {
    return fn();
  } finally {
    if (mark) fs.rmSync(mark, { force: true });
  }
}

/**
 * The pid of a `goal.mjs run` or `with-lock` alive in the worktree at `wt`, or null. The process asking and the marked
 * commands it runs under are not counted (`with-lock x -- goal.mjs worktree return` marks the worktree it stands in).
 */
function liveWriter(wt, { own = false } = {}) {
  try {
    const dir = marksOf(wt);
    if (!dir) return null;
    const mine = new Set(own ? [] : [String(process.pid), ...(process.env.GOAL_LIVE_PIDS ?? '').split(',')]);
    const mark = liveMarks(dir).find((m) => m.alive && !mine.has(path.basename(m.file)));
    return mark ? path.basename(mark.file) : null;
  } catch {
    return null; // the worktree went away under the read (a return, gc)
  }
}
/** The marks folder of the worktree rooted at `wt`, or null: a path whose worktree is gone would answer for the repo around it. */
const marksOf = (wt) => {
  const dir = wt && fs.existsSync(wt) && !notWorktreeRoot(wt) ? liveDir(wt) : null;
  return dir && fs.existsSync(dir) ? dir : null;
};
const busyWith = (pid) => `a live goal.mjs run or with-lock in it (pid ${pid})`;

/** When a `goal.mjs run` or `with-lock` last showed in the worktree at `wt` (seconds): `now` while one runs, else when the last one started or ended, else 0. Read-only. */
function liveSign(wt, now) {
  try {
    const dir = marksOf(wt);
    if (!dir) return 0;
    // A live mark counts as now for LIVE_MARK_HOURS from its start: past that the command is hung, and must not hide a dead ticket for ever.
    const alive = liveMarks(dir).filter((m) => m.alive).map((m) => fs.statSync(m.file).mtimeMs / 1000 + LIVE_MARK_HOURS * 3600);
    return Math.max(fs.statSync(dir).mtimeMs / 1000, ...alive.map((until) => Math.min(now / 1000, until)));
  } catch {
    return 0; // the worktree went away under the read (a return, gc): no sign, never a crash of check or next
  }
}

/** Where every repo's control plane lives by default; `--state-root` and TO_AUTO_HOME name others. */
export const STATE_ROOT = path.join(os.homedir(), '.local', 'state', 'to-auto');

/**
 * Runs that are live now under every control plane in `root` (plus TO_AUTO_HOME): registered, not done, stopped or a
 * dry run, and moved within `staleHours` (an abandoned run is check's STALE, not a reason to hold anything forever).
 * An unreadable registry is skipped here and reported by `check --all`.
 */
export function liveRuns(root = STATE_ROOT, { staleHours = STALE_GC_HOURS, now = Date.now() } = {}) {
  const dirs = fs.existsSync(root) ? fs.readdirSync(root).map((d) => path.join(root, d)) : [];
  if (process.env.TO_AUTO_HOME) dirs.push(path.resolve(process.env.TO_AUTO_HOME));
  const live = [];
  for (const dir of [...new Set(dirs)].filter(hasMarker).sort()) {
    let runs = [];
    try { runs = readRegistry(dir); } catch { continue; }
    for (const r of runs.filter((x) => !FINISHED_RUNS.has(x.status))) {
      let age = 0;
      try { age = runAge(dir, r, now); } catch { /* no age: counted live */ }
      if (age <= staleHours * 3600) live.push({ state: dir, slug: r.slug, status: r.status });
    }
  }
  return live;
}

/** Every registered run under every control plane in `root` (plus TO_AUTO_HOME when it is one): one line per problem. */
export function checkAll(root, opts = {}) {
  const dirs = fs.existsSync(root) ? fs.readdirSync(root).map((d) => path.join(root, d)) : [];
  if (process.env.TO_AUTO_HOME) dirs.push(path.resolve(process.env.TO_AUTO_HOME));
  const lines = [];
  for (const dir of [...new Set(dirs)].filter(hasMarker).sort()) {
    let runs;
    try {
      runs = readRegistry(dir);
    } catch (error) {
      lines.push(`${dir} - RUNS_UNREADABLE ${error.message}`);
      continue;
    }
    for (const run of runs) {
      try {
        for (const p of checkRun(dir, run.slug, opts).problems) lines.push(`${dir} ${run.slug} ${p.code} ${p.message}`);
      } catch (error) {
        lines.push(`${dir} ${run.slug} RUN_UNCHECKABLE ${error.message.split('\n')[0]}`);
      }
    }
  }
  return lines;
}

/**
 * Whether the agent session `agent` must keep going instead of ending its turn: it registered a run (runs.json `agent`)
 * that is not done, a dry run or stopped, and that run committed since the last nudge. The nudge record in `sessions` is
 * the loop breaker: an agent that ends two turns with no commit of its run between them is let go. Only the run's own
 * commits count: runs of one repo share a control plane, so its HEAD would keep an idle session going on a peer's commits.
 */
// ponytail: progress is the run's newest commit, so an orchestrator idling on one long worker past a nudge stops once;
// `check --all` STALE is the backstop. Upgrade: also count an in-flight ticket's live worker pid as progress.
export function keepGoing(root, agent, sessions) {
  const stop = (reason) => ({ continue: false, reason });
  if (!AGENT_ID.test(agent ?? '')) return stop('no agent id');
  const dirs = fs.existsSync(root) ? fs.readdirSync(root).map((d) => path.join(root, d)) : [];
  if (process.env.TO_AUTO_HOME) dirs.push(path.resolve(process.env.TO_AUTO_HOME));
  for (const dir of [...new Set(dirs)].filter(hasMarker).sort()) {
    let runs;
    try { runs = readRegistry(dir); } catch { continue; }
    const run = runs.find((r) => r.agent === agent && !['done', 'dry-run', 'stopped'].includes(r.status));
    // A STOP mark releases the agent even while the registry may still call the run active — `stop` commits the file and the
    // stopped status together, and `next` refuses it until `resume` — so this agent is let go past every run in this state dir.
    if (!run || fs.existsSync(path.join(dir, 'runs', run.slug, 'STOP'))) continue;
    const head = runCommits(dir, run.slug)[0]?.sha ?? 'none';
    const record = path.join(sessions, `${agent}.nudge`);
    const last = fs.existsSync(record) ? fs.readFileSync(record, 'utf8').trim() : null;
    if (last === head) return stop(`${run.slug}: no commit of the run since the last nudge`);
    fs.mkdirSync(sessions, { recursive: true });
    fs.writeFileSync(record, `${head}\n`);
    const at = next(dir, run.slug);
    return {
      continue: true,
      slug: run.slug,
      reason: `to-auto run ${run.slug} is ${run.status} (next: ${at.stage ? `stage ${at.stage} ${at.name ?? ''}` : at.reason}). Never end a turn while it is active: re-enter per LEDGER.md (\`goal.mjs next ${run.slug}\`) and continue the pipeline. A real stop is \`goal.mjs stop ${run.slug}\`; a blocker goes in NOW \`blockers:\` and work continues.`,
    };
  }
  return stop('no active run for this agent');
}

/**
 * After a compaction (the harness's SessionStart hook, source `compact`): record it in the ledger of the run this session
 * owns, so every skill counts as unloaded again, and return the re-entry packet to print into the session. The rule used
 * to ask the model to save NOW before an event it cannot foresee and to remember the steps after it.
 */
export function reentry(root, agent) {
  if (!AGENT_ID.test(agent ?? '')) return null;
  const dirs = fs.existsSync(root) ? fs.readdirSync(root).map((d) => path.join(root, d)) : [];
  if (process.env.TO_AUTO_HOME) dirs.push(path.resolve(process.env.TO_AUTO_HOME));
  for (const dir of [...new Set(dirs)].filter(hasMarker).sort()) {
    let run;
    try { run = readRegistry(dir).find((r) => r.agent === agent && !['done', 'dry-run', 'stopped'].includes(r.status)); } catch { continue; }
    if (!run || fs.existsSync(path.join(dir, 'runs', run.slug, 'STOP'))) continue;
    event(dir, run.slug, 'compact', 'context compacted');
    const at = next(dir, run.slug);
    const goal = path.join(ROOT, 'scripts', 'goal.mjs');
    return [
      `to-auto run ${run.slug} is ${run.status} and this session's context was just compacted. Before any other action:`,
      `1. Read ${path.join(ROOT, 'to-auto', 'CORE.md')}${at.phase ? ` and ${path.join(ROOT, 'to-auto', at.phase)}` : ''}.`,
      `2. \`node ${goal} next ${run.slug}\` (${at.stage ? `stage ${at.stage} ${at.name}` : at.reason}), then the ledger's NOW block in ${path.join(dir, 'runs', run.slug, 'ledger.md')}.`,
      ...(at.skills_to_load ? [`3. Load again by path, each with \`node ${path.join(ROOT, 'scripts', 'matt.mjs')} resolve <name> --slug ${run.slug}\`: ${at.skills_to_load.join(', ')}. What you remember of a skill is not the skill.`] : []),
      `Then \`node ${goal} check ${run.slug}\` must exit 0.`,
    ].join('\n');
  }
  return null;
}

// ------------------------------------------------------------- tickets

/** A local-tracker ticket: the three lines CONTROL.md § Tracker grammar requires. */
export function parseTicket(text) {
  // `**Status:** <status>` or `**Status:** <status>: <reason>` (e.g. `blocked: prerequisite 03 stuck`).
  const [, status, reason = ''] = text.match(STATUS_LINE) ?? [];
  const blocked = text.match(/^\*\*Blocked by:\*\* (.+)$/m)?.[1]?.trim();
  const claims = text.match(/^\*\*Claims:\*\* (.+)$/m)?.[1];
  const capability = text.match(/^\*\*Capability:\*\* (.+)$/m)?.[1]?.trim() ?? DEFAULT_CAPABILITY;
  // `**From review:** NN` marks a fix ticket born from ticket NN's review; the chain bounds review→fix depth.
  const fromLine = text.match(FROM_REVIEW_LINE)?.[1]?.trim();
  const fromReview = fromLine === undefined ? null : ticketId(fromLine.match(/^(\d+)\b/)?.[1] ?? '');
  const problems = [];
  if (!CAPABILITY.test(capability)) problems.push(`unknown capability ${capability} (lightweight|standard|advanced / low|medium|high)`);
  if (!status) problems.push('no **Status:** line');
  else if (!STATUSES.has(status)) problems.push(`unknown status ${status} (${[...STATUSES].join(' | ')})`);
  if (fromLine !== undefined && !fromReview) problems.push(`unreadable **From review:** "${fromLine}" (the number of the ticket whose review found it, e.g. 04)`);
  if (!blocked) problems.push('no **Blocked by:** line');
  if (!claims) problems.push('no **Claims:** line');
  const blockers = [];
  // to-tickets writes `None (can start immediately)` and `01 (why)`; a parenthetical or a trailing title is prose.
  const edges = (blocked ?? '').replace(/\([^)]*\)/g, '').trim();
  if (blocked && !/^None\b/i.test(edges)) {
    for (const token of edges.split(',').map((b) => b.trim()).filter(Boolean)) {
      const id = ticketId(token.match(/^(\d+)(?:$|[\s:\u2013-])/)?.[1] ?? '');
      if (id) blockers.push(id);
      else problems.push(`unreadable blocker "${token}" (use ticket numbers, e.g. 03)`);
    }
  }
  const parsed = { exclusive: [], 'shared-regenerate': [], guarded: [] };
  for (const part of (claims ?? '').split(';')) {
    const m = part.trim().match(/^(exclusive|shared-regenerate|guarded):\s*(.*)$/);
    if (!m) {
      if (part.trim()) problems.push(`unreadable claims part "${part.trim()}" (each ;-part starts with exclusive:, shared-regenerate: or guarded:; paths inside a part are comma-separated)`);
      continue;
    }
    // `none` is the placeholder for an empty class, never a path: two tickets with `exclusive: none` do not overlap.
    parsed[m[1]].push(...m[2].split(',').map((c) => c.trim()).filter((c) => c && c !== 'none'));
  }
  return { status, reason, blockers, claims: parsed, capability, fromReview, problems };
}

/** How many review→fix generations separate a ticket from original work: 0 for a planned ticket. */
function reviewDepth(tickets, id, seen = new Set()) {
  const from = tickets.get(id)?.fromReview;
  if (!from || seen.has(id)) return 0;
  seen.add(id);
  return 1 + reviewDepth(tickets, from, seen);
}

function readTickets(issues) {
  const { files, duplicates } = ticketFiles(issues);
  return { duplicates, tickets: new Map([...files].map(([id, file]) => [id, { file, ...parseTicket(fs.readFileSync(file, 'utf8')) }])) };
}

export function frontier(control, feature) {
  const { tickets, duplicates } = readTickets(path.join(control, 'tracker', feature, 'issues'));
  const malformed = [...duplicates];
  const held = [];
  const entry = readRegistry(control).find((r) => r.slug === feature);
  for (const [id, t] of tickets) {
    for (const b of t.blockers) if (!tickets.has(b)) t.problems.push(`blocked by unknown ticket ${b}`);
    if (t.fromReview && !tickets.has(t.fromReview)) t.problems.push(`from the review of unknown ticket ${t.fromReview}`);
    // Only before dispatch, when the Claims line can still be corrected: a dispatched ticket meets `guarded` at `merge`.
    // Held, never malformed: these keep one ticket off the frontier while its Claims line can still be corrected, and the
    // rest of the tracker stays open (one such ticket once would have stopped every dispatch of a live run).
    if (t.status === 'ready-for-agent') {
      const why = guardedCriteria(fs.readFileSync(t.file, 'utf8'));
      // A CI or migration path is changed only under the owner's grant, at stage 6 as after it: the claim waits for one.
      const ungranted = t.claims.exclusive.filter((c) => NEEDS_GRANT.has(guardedKind(c)) && !grantFor(entry, c));
      if (ungranted.length) why.push(`claims ${ungranted.join(', ')} (CI or migration) with no grant: ${grantHint(feature, ungranted)}`);
      if (why.length) held.push({ id, file: t.file, problems: why });
    }
    if (t.problems.length) malformed.push({ id, file: t.file, problems: t.problems });
  }
  const ready = [...tickets].filter(([id, t]) => t.status === 'ready-for-agent' && !held.some((h) => h.id === id) && t.blockers.every((b) => tickets.get(b)?.status === 'done')).map(([id]) => id);
  const open = [...tickets].filter(([, t]) => !['done', 'stuck'].includes(t.status));
  const conflicts = [];
  for (let i = 0; i < open.length; i += 1) {
    for (let j = i + 1; j < open.length; j += 1) {
      const [a, ta] = open[i];
      const [b, tb] = open[j];
      if (dependsOn(tickets, a, b) || dependsOn(tickets, b, a)) continue;
      for (const ca of ta.claims.exclusive) {
        for (const cb of tb.claims.exclusive) if (claimsOverlap(ca, cb)) conflicts.push({ tickets: [a, b], claims: [ca, cb] });
      }
    }
  }
  const capability = Object.fromEntries([...tickets].map(([id, t]) => [id, t.capability]));
  for (const [id, t] of open) {
    const depth = reviewDepth(tickets, id);
    if (depth > MAX_REVIEW_DEPTH) malformed.push({ id, file: t.file, problems: [`review→fix depth ${depth} exceeds ${MAX_REVIEW_DEPTH}: a fix ticket of a fix ticket is the last generation, so these findings go to NOW leads: (BUILD.md step 6)`] });
  }
  // The fix budget bounds how many review→fix tickets a run makes in all, not only how deep a chain goes: one per planned ticket.
  const fixes = [...tickets].filter(([, t]) => t.fromReview).map(([id]) => id).sort();
  const budget = Math.max(MIN_FIX_BUDGET, tickets.size - fixes.length);
  for (const id of fixes.slice(budget)) {
    const t = tickets.get(id);
    if (['done', 'stuck'].includes(t.status)) continue;
    malformed.push({ id, file: t.file, problems: [`fix ticket ${id} is past the run's review→fix budget of ${budget} (one per planned ticket): its findings go to NOW leads: for a follow-up run, and the ticket is closed with \`goal.mjs status ${feature} ${id} stuck -- fix budget spent\` (BUILD.md step 6)`] });
  }
  // After a landing: the blocked tickets every blocker of which is done (with why they still say blocked), and the ones a stuck blocker will never free.
  const state = (b) => tickets.get(b)?.status;
  const releasable = [...tickets].filter(([, t]) => t.status === 'blocked' && t.blockers.length && t.blockers.every((b) => state(b) === 'done')).map(([id, t]) => ({ id, reason: t.reason }));
  const unreachable = [...tickets].filter(([, t]) => ['blocked', 'ready-for-agent'].includes(t.status) && t.blockers.some((b) => state(b) === 'stuck')).map(([id, t]) => ({ id, behind: t.blockers.filter((b) => state(b) === 'stuck') }));
  return { feature, frontier: malformed.length ? [] : ready, malformed, conflicts, ...(held.length && { held }), ...(releasable.length && { releasable }), ...(unreachable.length && { unreachable }), capability, cross_run: crossRun(control, feature, open) };
}

const FINISHED_RUNS = new Set(['done', 'stopped', 'dry-run']);

/** Exclusive-claim overlaps with open tickets of other unfinished runs: separate branches, so the second merge conflicts. */
function crossRun(control, feature, open) {
  const found = [];
  for (const run of readRegistry(control)) {
    if (run.slug === feature || FINISHED_RUNS.has(run.status)) continue;
    const issues = path.join(control, 'tracker', run.slug, 'issues');
    if (!fs.existsSync(issues)) continue;
    for (const [b, file] of ticketFiles(issues).files) {
      const tb = parseTicket(fs.readFileSync(file, 'utf8'));
      if (['done', 'stuck'].includes(tb.status)) continue;
      for (const [a, ta] of open) {
        for (const ca of ta.claims.exclusive) {
          for (const cb of tb.claims.exclusive) if (claimsOverlap(ca, cb)) found.push({ run: run.slug, tickets: [a, b], claims: [ca, cb] });
        }
      }
    }
  }
  return found;
}

/** Under the frontier lock, so two orchestrators never take the same ticket. */
/** NOW's concurrency budget (`concurrent N` or `max_concurrent_tickets N` in `budgets:`), or null when the run set none. */
function concurrencyCap(control, feature) {
  const m = nowField(control, feature, 'budgets').match(/\b(?:max_concurrent_tickets|concurrent(?:\s+tickets)?)\s*[:=]?\s*(\d+)|\b(\d+)\s+concurrent\b/);
  return m ? Number(m[1] ?? m[2]) : null;
}
const inFlightIds = (control, feature) => ticketsByStatus(control, feature)?.['in-flight'] ?? [];

export function take(repo, feature, max) {
  const control = requireControl(repo);
  return withLock(repo, `frontier-${feature}`, () => {
    const { frontier: ready, malformed, conflicts } = frontier(control, feature);
    if (malformed.length || conflicts.length) throw new Refusal(`tracker ${feature} fails the claims gate; run \`goal.mjs frontier ${feature}\``);
    const entry = readRegistry(control).find((r) => r.slug === feature);
    const diverged = entry && ready.length && max > 0 ? targetDrift(control, entry) : null;
    if (diverged) throw new Refusal(diverged.message);
    // `take <feature> 22` once meant ticket 22 and took the whole frontier: the count never passes the run's free slots.
    const cap = concurrencyCap(control, feature);
    const free = cap === null ? Infinity : Math.max(0, cap - inFlightIds(control, feature).length);
    const taken = ready.slice(0, Math.max(0, Math.min(max, free)));
    for (const id of taken) setStatus(repo, feature, id, 'in-flight');
    // BUILD.md writes each taken ticket's contract to runs/<feature>/tickets/<NN>.goal.md.
    if (taken.length) fs.mkdirSync(path.join(control, 'runs', feature, 'tickets'), { recursive: true });
    return taken;
  });
}

/**
 * A ticket-file write commits only its own change, so a hand edit never rides in under a status or claims
 * message. Ticked acceptance boxes are the one edit allowed through: BUILD.md step 6 ticks them before `done`.
 */
function requireCommitted(control, file) {
  const rel = path.relative(control, file);
  const committed = committedText(control, rel);
  const untick = (t) => t.replace(/^(\s*- )\[[xX]\]/gm, '$1[ ]');
  if (committed === null || untick(committed) !== untick(fs.readFileSync(file, 'utf8'))) {
    throw new Refusal(`${rel} has uncommitted edits; commit them first with their own reason: \`goal.mjs commit -m "<why>" ${rel}\``);
  }
}

/** The one tracker file for a ticket number, refusing a number two files share. */
function ticketFile(issues, feature, id) {
  const want = ticketId(String(id));
  const { files, duplicates } = ticketFiles(issues);
  if (duplicates.some((d) => d.id === want)) throw new Error(`ticket number ${want} is used by more than one file in tracker/${feature}/issues`);
  const file = files.get(want);
  if (!file) throw new Error(`no ticket ${id} in tracker/${feature}/issues`);
  return { want, file };
}

/**
 * Move one ticket along TICKET_MOVES. Leaving ready-for-agent for in-flight is a dispatch and passes the gate `take` does;
 * needs-human back to in-flight is a resume. Done needs `landed`, the commit that carries the ticket on the integration branch.
 */
export function setStatus(repo, feature, id, status, { reason = '', landed = null } = {}) {
  if (!STATUSES.has(status)) throw new UsageError(`unknown status ${status} (${[...STATUSES].join(' | ')})`);
  reason = reason.trim();
  if (/[\r\n]/.test(reason)) throw new UsageError('a status reason is one line');
  if (reason && !MAY_HAVE_REASON.has(status) && status !== 'ready-for-agent') throw new UsageError(`only ${[...MAY_HAVE_REASON].join(', ')} carry a reason`);
  if (NEEDS_REASON.has(status) && !reason) throw new UsageError(`${status} needs its reason: \`goal.mjs status ${feature} ${id} ${status} -- <why>\``);
  if (landed !== null && status !== 'done') throw new UsageError('--landed goes with done');
  const control = requireControl(repo);
  const issues = path.join(control, 'tracker', feature, 'issues');
  // Read-modify-write under the same lock take uses, so no status flip is lost.
  return withLock(repo, `frontier-${feature}`, () => {
    const { want, file } = ticketFile(issues, feature, id);
    requireCommitted(control, file);
    let text = fs.readFileSync(file, 'utf8');
    const from = parseTicket(text).status;
    if (!from) throw new Error(`${path.basename(file)} has no **Status:** line`);
    if (from === status && parseTicket(text).reason === reason) return 'nothing to commit';
    const undispatch = from === 'in-flight' && status === 'ready-for-agent';
    if (reason && status === 'ready-for-agent' && !undispatch) throw new UsageError('ready-for-agent carries a reason only when it takes an in-flight ticket back');
    const files = [path.relative(control, file)];
    let dropContract = null;
    if (undispatch) {
      if (!reason) throw new UsageError(`taking an in-flight ticket back needs its reason: \`goal.mjs status ${feature} ${id} ready-for-agent -- <why it was not dispatched>\``);
      const why = touched(control, feature, want);
      if (why) throw new Refusal(`ticket ${want} cannot go back to ready-for-agent: ${why}, so a worker has been on it. A dispatched ticket leaves in-flight as done, stuck or needs-human; its re-plan is stuck, then ready-for-agent`);
      // The contract was drafted from criteria that may now change: the next dispatch drafts it again.
      // It is deleted inside the rollback below, so a failed status commit puts it back.
      const contract = path.join('runs', feature, 'tickets', `${want}.goal.md`);
      if (fs.existsSync(path.join(control, contract))) {
        files.push(contract);
        dropContract = path.join(control, contract);
      }
      // The tree goes back and its branch goes before ready-for-agent is published, under this lock: no take sees the
      // ticket free while its tree is still handed out, the next dispatch cuts a fresh one from the run head, and a
      // failure here leaves the ticket in flight, so the same command can be run again.
      const wt = readJson(path.join(control, 'runs', feature, 'worktrees.json'))[`t${want}`];
      const ws = workspaceOf(repo, control);
      const tip = wt?.branch ? spawnSync('git', ['-C', ws, 'rev-parse', '--verify', '--quiet', `refs/heads/${wt.branch}`], { encoding: 'utf8' }).stdout.trim() : '';
      // A tree already returned skips `touched`'s commit check: the branch itself must still sit at the ticket base.
      const ticketBase = committedText(control, contract)?.match(TICKET_BASE)?.[1];
      if (tip && tip !== ticketBase) throw new Refusal(`ticket ${want} cannot go back to ready-for-agent: its branch ${wt.branch} is at ${tip.slice(0, 12)}, not ${ticketBase ? `its ticket base ${ticketBase.slice(0, 12)}` : 'a ticket base any contract records'}, so a worker may have committed there. It leaves in-flight as done, stuck or needs-human`);
      if (wt?.state === 'active') worktreeReturn(repo, feature, want);
      if (tip) {
        const del = spawnSync('git', ['-C', ws, 'branch', '--quiet', '-D', wt.branch], { encoding: 'utf8' });
        if (del.status !== 0) throw new Refusal(`ticket ${want} stays in flight: its branch ${wt.branch} could not be deleted (${del.stderr.trim()}); free it (\`git -C ${ws} worktree prune\`), then run this again`);
      }
    }
    if (from !== status && !TICKET_MOVES[from]?.includes(status)) {
      throw new Refusal(`ticket ${want} cannot go from ${from} to ${status} (from ${from}: ${TICKET_MOVES[from]?.join(', ') || 'nothing, it is final'})`);
    }
    let subject = `→ ${status}`;
    if (status === 'in-flight' && from === 'ready-for-agent') {
      const { frontier: ready, malformed, conflicts, held = [] } = frontier(control, feature);
      if (malformed.length || conflicts.length) throw new Refusal(`tracker ${feature} fails the claims gate; run \`goal.mjs frontier ${feature}\``);
      const why = held.find((h) => h.id === want);
      if (why) throw new Refusal(`ticket ${want} is held off the frontier: ${why.problems.join('; ')}`);
      if (!ready.includes(want)) throw new Refusal(`ticket ${want} is not on the frontier (ready-for-agent with every blocker done); dispatch it with \`goal.mjs take\``);
      const entry = readRegistry(control).find((r) => r.slug === feature);
      const diverged = entry ? targetDrift(control, entry) : null;
      if (diverged) throw new Refusal(diverged.message);
      const cap = concurrencyCap(control, feature);
      const flying = inFlightIds(control, feature);
      if (cap !== null && flying.length >= cap) throw new Refusal(`no free slot: ${flying.length} of concurrent ${cap} in flight (${flying.join(', ')}); land or park one first (NOW budgets: is the run's own limit, PIPELINE.md § Budgets)`);
    }
    if (status === 'in-flight' && from === 'ready-for-agent') {
      // A ticket dispatched before comes back with whatever its re-plan changed on record: the freeze follows the status
      // word, so without this line a criterion could be rewritten between two dispatches and nobody would read of it.
      const before = dispatchCommit(control, files[0], feature, want);
      const was = before ? ticketCriteria(git(control, ['show', `${before}:${files[0]}`])).map(norm) : null;
      const now = ticketCriteria(text).map(norm);
      const delta = was ? [...now.filter((c) => !was.includes(c)).map((c) => `+"${c}"`), ...was.filter((c) => !now.includes(c)).map((c) => `-"${c}"`)] : [];
      if (delta.length) {
        const note = `criteria changed since the dispatch at ${before.slice(0, 8)}: ${delta.join(', ')}`;
        // The subject stays the dispatch subject: `dispatchCommit` finds the baseline by it.
        text = `${text.replace(/\n*$/, '\n')}**Re-planned:** ${note}\n`;
      }
    }
    if (status === 'in-flight' && from === 'needs-human') subject = '→ in-flight (resumed)';
    if (status === 'done') {
      if (landed === null) throw new UsageError(`done needs --landed <sha>: the commit that carries ticket ${want} on the integration branch`);
      const sha = doneGate(repo, control, feature, want, file, text, landed);
      subject = `→ done (landed ${sha.slice(0, 12)})`;
    }
    if (reason) subject += `: ${reason}`;
    if (undispatch) reason = '';
    const waived = new Set(waivedCriteria(text));
    const ticked = status === 'done' ? text.replace(/^(\s*- )\[ \] (.+)$/gm, (line, lead, c) => (waived.has(c.trim()) ? line : `${lead}[x] ${c}`)) : text;
    return restoringOnThrow(files.map((f) => path.join(control, f)), () => {
      if (dropContract) fs.rmSync(dropContract);
      // A function, never a string: `$&` or `$'` in a reason would splice the old line or the rest of the ticket in.
      fs.writeFileSync(file, ticked.replace(STATUS_LINE, () => `**Status:** ${status}${reason ? `: ${reason}` : ''}`));
      return commit(repo, `[${feature}] ticket ${want} ${subject}`, files, { owner: 'status' });
    });
  });
}

/**
 * A dispatched ticket is done only when what landed is what its receipt proves (BUILD.md step 5.0): the committed receipt
 * passes the check against git at its own head, the ticket's claims and criteria are the dispatched ones, and `landed`
 * either contains that head or carries the same change (equal `git patch-id`, so a squash merge counts). Returns landed's sha.
 */
function doneGate(repo, control, feature, want, file, ticketText, landed) {
  const problems = sinceDispatch(file);
  // Commits live where runs commit: the clone `prepare` made, when there is one, not the user repo.
  repo = workspaceOf(repo, control);
  const tickets = path.join(control, 'runs', feature, 'tickets');
  const receiptFile = path.join(tickets, `${want}.receipt.md`);
  if (!fs.existsSync(receiptFile)) throw new Refusal(`ticket ${want} has no receipt at ${path.relative(control, receiptFile)}`);
  requireCommitted(control, receiptFile);
  const text = fs.readFileSync(receiptFile, 'utf8');
  const r = receiptJson(text) ?? {};
  const head = typeof r.head === 'string' ? commitOf(repo, r.head) : null;
  const base = typeof r.ticket_base === 'string' ? commitOf(repo, r.ticket_base) : null;
  // `landed` is the commit carrying the ticket, or the range `<before>..<after>` the merger fast-forwarded the run branch by.
  const [from, to] = landed.includes('..') ? landed.split('..') : [null, landed];
  const landedSha = commitOf(repo, to);
  const fromSha = from === null ? null : commitOf(repo, from);
  if (!head || !base) throw new Refusal(`ticket ${want}'s receipt names head ${r.head} and ticket_base ${r.ticket_base}; both must be commits in this repository (fetch first)`);
  if (!landedSha || (from !== null && (!fromSha || !ancestorOf(repo, fromSha, landedSha)))) throw new Refusal(`landed ${landed} is not a commit or a <before>..<after> range in this repository (fetch first)`);
  const contract = path.join(tickets, `${want}.goal.md`);
  const contractBase = fs.existsSync(contract) ? fs.readFileSync(contract, 'utf8').match(TICKET_BASE)?.[1] : null;
  if (contractBase && commitOf(repo, contractBase) !== base) problems.push(`receipt ticket_base ${base.slice(0, 12)} is not the contract's Ticket base ${contractBase}`);
  const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-receipt-'));
  try {
    git(repo, ['worktree', 'add', '-q', '--detach', wt, head]);
    const checked = checkReceipt({ text, worktree: wt, base, ticketText });
    problems.push(...checked.problems);
    if (checked.conclusion !== 'completed') problems.push(`conclusion is ${JSON.stringify(checked.conclusion)}, not completed`);
  } finally {
    spawnSync('git', ['-C', repo, 'worktree', 'remove', '--force', wt]);
    fs.rmSync(wt, { recursive: true, force: true });
  }
  const contains = spawnSync('git', ['-C', repo, 'merge-base', '--is-ancestor', head, landedSha]).status === 0;
  if (!contains) {
    const landedId = patchId(repo, fromSha ?? `${landedSha}^`, landedSha);
    if (!landedId || landedId !== patchId(repo, base, head)) problems.push(`landed ${landedSha.slice(0, 12)} neither contains receipt head ${head.slice(0, 12)} nor carries the same change (patch-id); get a receipt for what actually landed`);
  }
  if (problems.length) throw new Refusal(`ticket ${want} is not done: ${problems.join('; ')}`);
  return landedSha;
}

/** `git patch-id --stable` of a diff: equal ids mean the same change, whatever line numbers or merge base it moved to. */
function patchId(cwd, from, to) {
  const diff = spawnSync('git', ['-C', cwd, 'diff', from, to], { encoding: 'utf8', maxBuffer: 1 << 30 });
  if (diff.status !== 0 || !diff.stdout) return null;
  return spawnSync('git', ['-C', cwd, 'patch-id', '--stable'], { input: diff.stdout, encoding: 'utf8' }).stdout.split(' ')[0] || null;
}

const CLAIMS_LINE = /^\*\*Claims:\*\* (.+)$/m;
const TICKET_BASE = /^- Ticket base: (\S+)/m;
const AMENDED = /^\*\*Claims amended:\*\* /gm;
export const MAX_AMENDMENTS = 2;
// Guarded paths, one definition for every gate (claims at stage 6, amendments, landing, hand-back). CI workflows and
// migrations need the owner's grant whenever a ticket would change them. A top-level file is planned scope when a ticket
// claims it at stage 6 (PLAN.md), and guarded after: an amendment or a review fix adds one only under a grant.
// ponytail: migration folders as the common frameworks name them (Rails db/migrate, Flyway migration, EF Core Migrations,
// Alembic); a project that keeps schema changes elsewhere is not matched, and would need its own pattern in NOW.
const CI_PATHS = /^(?:\.github\/|\.gitlab-ci|\.circleci\/)/i;
const MIGRATION_PATHS = /(?:^|\/)(?:migrations?|migrate|alembic\/versions)(?:\/|$)/i;
/** `ci`, `migration` or `top-level` for a guarded path, else null. */
export function guardedKind(file) {
  const f = claimRoot(file);
  if (CI_PATHS.test(f)) return 'ci';
  if (MIGRATION_PATHS.test(f)) return 'migration';
  return /^[^/]+$/.test(f) ? 'top-level' : null;
}
// The kinds no ticket changes without a grant, planned or not; a top-level file needs one only once planning is over.
const NEEDS_GRANT = new Set(['ci', 'migration']);
// A grant counts only while it still quotes the owner naming the path: runs.json can be edited by hand.
const grantFor = (entry, file) => (entry?.grants ?? []).find((g) => g.paths?.some((p) => claimCovers(p, claimRoot(file))) && grantStands(entry, g, file));
const grantHint = (slug, paths) => `if the owner's own words name it, record them with \`goal.mjs grant ${slug} ${paths.join(' ')} -- "<their words>"\` (checked against what the owner wrote); if none do, it is a blocker`;

/**
 * Every guarded file the run's own commits changed (first-parent, no merges, since the recorded base: the target merged
 * into the run branch adds none, and a target fast-forwarded to the run head hides none), each with its kind and the grant
 * covering it (source and the owner's quoted words) or `none`. Read from the branch, never the Claims lines, so no
 * relabelled claim hides one. The owner judges at hand-back whether the quoted words cover the path.
 */
function guardedChanges(control, entry) {
  const record = readJson(path.join(control, 'runs', entry.slug, 'worktrees.json')).run;
  const ws = readJson(path.join(control, 'workspace.json')).workspace;
  if (!record?.branch || !record.base || !ws || !fs.existsSync(ws)) return [];
  const log = spawnSync('git', ['-C', ws, 'log', '--first-parent', '--no-merges', '--no-renames', '--name-only', '--format=', `${record.base}..${record.branch}`], { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (log.status !== 0) return [];
  return [...new Set(log.stdout.split('\n').filter((f) => f && guardedKind(f)))].sort().map((f) => {
    const g = grantFor(entry, f);
    return { path: f, kind: guardedKind(f), grant: g?.source ?? 'none', ...(g?.quote && { quote: g.quote }) };
  });
}

/**
 * Record which of the owner's words authorize `targets` for this run: repo paths, `push:<remote>` (or `push:*`) or `pr`.
 * `quote` must be words the owner wrote (`ownerWords`: the session's own prompts, kept by the harness hook, else the
 * objective), at least three of them unless it is a whole message, and must name every target (`quoteNames`). An
 * orchestrator cannot author the text a grant stands on; whether those words mean what the run takes them to mean is the
 * owner's call, so `next` returns every grant with its quotation for the hand-back.
 */
export function grant(repo, slug, targets, quote) {
  assertSlug(slug);
  targets = targets.map((p) => (GRANT_TARGET.test(p) ? p : p.replace(/^(?:\.\/)+/, '')));
  const outside = targets.filter((p) => !GRANT_TARGET.test(p) && (!p || p === '.' || path.isAbsolute(p) || p.split('/').includes('..') || /[\r\n,;:]/.test(p)));
  if (!targets.length || outside.length) throw new UsageError(`grant takes repo-relative paths inside the repo, \`push:<remote>\` or \`pr\`${outside.length ? `, got ${outside.join(', ')}` : ''}`);
  quote = String(quote ?? '').replace(/\s+/g, ' ').trim();
  if (!quote) throw new UsageError('a grant quotes the owner: `goal.mjs grant <slug> <path>... -- "<their words>"`');
  const control = requireControl(repo);
  return withLock(repo, 'registry', () => withLock(repo, 'control', () => {
    refuseUncommittedSoleEdits(control, ['runs.json']);
    const runs = readRegistry(control);
    const entry = runs.find((r) => r.slug === slug);
    if (!entry) throw new Refusal(`no run ${slug} in runs.json`);
    const words = ownerWords(entry);
    const source = ownerQuote(quote, words, 3);
    if (source && prohibited(quote, words)) throw new Refusal(`where the owner wrote "${quote}" they said not to (never, don't, no, without...): a prohibition is no grant. Quote words that ask for it; without them it is a blocker for the hand-back`);
    const revoked = source && laterProhibition(quote, targets, words);
    if (revoked) throw new Refusal(`after writing "${quote}" the owner said not to (${revoked}): their latest word on a target wins. A grant needs them to ask for it again; until then it is a blocker for the hand-back`);
    if (!source) throw new Refusal(`"${quote}" is not something the owner wrote: a grant quotes at least three words in a row (or a whole message) from ${words[0].source === 'objective' ? 'the objective, the only owner text this harness keeps' : 'a message the owner sent this session'}. A decision or a reading the orchestrator wrote is never a grant; a target nobody granted is a blocker for the hand-back`);
    const unnamed = targets.filter((t) => !quoteNames(quote, t));
    if (unnamed.length) throw new Refusal(`the owner's words "${quote}" do not name ${unnamed.join(', ')}: a grant covers only what it names (the path, its file name or folder; CI, pipeline or workflow for CI files; migration or schema for migrations; push and the remote's name for \`push:<remote>\`, push and \"any remote\" for \`push:*\`; PR for \`pr\`). Unnamed, it is a blocker for the hand-back`);
    entry.grants = [...(entry.grants ?? []), { paths: targets, source, quote, at: new Date().toISOString() }];
    const writes = { 'runs.json': `${JSON.stringify(runs, null, 2)}\n` };
    const ledger = path.join('runs', slug, 'ledger.md');
    if (fs.existsSync(path.join(control, ledger))) writes[ledger] = withEvent(fs.readFileSync(path.join(control, ledger), 'utf8'), 'grant', `${targets.join(', ')} by "${quote}" (${source})`);
    writeAndCommit(repo, control, `[${slug}] grant ${targets.join(', ')}`.slice(0, 120), writes, { owner: 'registry' });
    return `granted ${targets.join(', ')} to ${slug} by "${quote}" (${source})`;
  }));
}

/**
 * Widen an in-flight ticket's claims after its implementer reported a claims breach. Tracker issue,
 * contract and ledger change in one commit; a guarded path, a new overlap inside the run, or a third
 * amendment (the ticket is mis-scoped) is refused and nothing changes. Other runs' overlaps are reported.
 */
export function amendClaims(repo, feature, id, kind, paths, why) {
  if (kind === 'guarded') throw new Refusal('a guarded path needs the owner\'s grant, never an amendment');
  if (!['exclusive', 'shared-regenerate'].includes(kind)) throw new UsageError(`claim kind must be exclusive or shared-regenerate, got ${kind}`);
  if (!paths.length || !why.trim()) throw new UsageError('claim needs at least one path and a reason');
  if (/[\r\n,;]/.test(paths.join('')) || /[\r\n]/.test(why)) throw new UsageError('paths hold no , ; or newline, and the reason is one line');
  paths = paths.map((p) => p.replace(/^(?:\.\/)+/, ''));
  const outside = paths.filter((p) => !p || path.isAbsolute(p) || p.split('/').includes('..'));
  if (outside.length) throw new UsageError(`claims are repo-relative paths inside the repo, got ${outside.join(', ')}`);
  const control = requireControl(repo);
  const issues = path.join(control, 'tracker', feature, 'issues');
  return withLock(repo, `frontier-${feature}`, () => {
    const { want, file } = ticketFile(issues, feature, id);
    const { files } = ticketFiles(issues);
    requireCommitted(control, file);
    const before = fs.readFileSync(file, 'utf8');
    const ticket = parseTicket(before);
    if (ticket.problems.length) throw new Refusal(`ticket ${want} is malformed: ${ticket.problems.join('; ')}`);
    const fresh = paths.filter((p) => !ticket.claims[kind].some((c) => claimCovers(c, claimRoot(p))));
    if (!fresh.length) return { commit: 'already claimed', claims: before.match(CLAIMS_LINE)[1], cross_run: [] };
    const declared = [...files.values()].flatMap((f) => parseTicket(fs.readFileSync(f, 'utf8')).claims.guarded);
    const run = readRegistry(control).find((r) => r.slug === feature);
    const guarded = fresh.filter((p) => (guardedKind(p) || declared.some((g) => claimsOverlap(g, p))) && !grantFor(run, p));
    if (guarded.length) throw new Refusal(`${guarded.join(', ')} is guarded; only the owner's grant authorizes it: ${grantHint(feature, guarded)}`);
    const amended = (before.match(AMENDED) ?? []).length;
    if (amended >= MAX_AMENDMENTS) throw new Refusal(`ticket ${want} already had ${amended} claims amendments, so it is mis-scoped: stop it and split it at PLAN.md 6b`);

    const oldLine = before.match(CLAIMS_LINE)[1];
    const newLine = withClaims(oldLine, kind, fresh);
    const note = `+${fresh.join(', ')} (${kind}): ${why.trim()}`;
    const contractRel = path.join('runs', feature, 'tickets', `${want}.goal.md`);
    const contractFile = path.join(control, contractRel);
    if (fs.existsSync(contractFile)) requireCommitted(control, contractFile);
    const contract = fs.existsSync(contractFile) ? fs.readFileSync(contractFile, 'utf8') : null;
    if (contract !== null && !contract.includes(oldLine)) throw new Refusal(`${contractRel} does not carry the ticket's Claims line verbatim; resync the contract first`);

    return restoringOnThrow([file, contractFile], () => {
      const known = new Set(frontier(control, feature).conflicts.map((c) => JSON.stringify(c)));
      fs.writeFileSync(file, before.replace(CLAIMS_LINE, () => `**Claims:** ${newLine}\n**Claims amended:** ${note}`));
      const after = frontier(control, feature);
      const added = after.conflicts.filter((c) => c.tickets.includes(want) && !known.has(JSON.stringify(c)));
      if (added.length) {
        fs.writeFileSync(file, before);
        const [c] = added;
        throw new Refusal(`the new claim overlaps ticket ${c.tickets.find((t) => t !== want)}'s ${c.claims.join(' / ')}; add a blocking edge or split the change into its own ticket`);
      }
      const changed = [path.relative(control, file)];
      if (contract !== null) {
        fs.writeFileSync(contractFile, contract.split(oldLine).join(newLine));
        changed.push(contractRel);
      }
      const cross = after.cross_run.filter((c) => c.tickets[0] === want && fresh.some((p) => claimsOverlap(p, c.claims[0])));
      const ledger = path.join('runs', feature, 'ledger.md');
      // The ledger is shared with `event`, so its read-modify-write holds the control lock like every other ledger write.
      const sha = withLock(repo, 'control', () => restoringOnThrow([path.join(control, ledger)], () => {
        if (fs.existsSync(path.join(control, ledger))) {
          appendEvent(path.join(control, ledger), 'claims', `${want} ${note}`);
          changed.push(ledger);
        }
        return commit(repo, `[${feature}] [claims] ${want} ${note}`, changed, { owner: 'claim' });
      }));
      return { commit: sha, claims: newLine, cross_run: cross };
    });
  });
}

export const MAX_WAIVERS = 1;

/**
 * Waive one acceptance criterion of an in-flight ticket that its committed receipt shows unmet and that is proven wrong or
 * unmeetable here (an equivalent mutant, files another in-flight ticket owns): a `**Waived:**` line plus a ledger event, one
 * commit. `carriedTo` names the ticket that now holds the criterion verbatim. One waiver per ticket; more means re-plan it.
 */
export function waive(repo, feature, id, index, why, { carriedTo = null } = {}) {
  if (!why.trim() || /[\r\n]/.test(why)) throw new UsageError('waive needs a one-line reason');
  const control = requireControl(repo);
  const issues = path.join(control, 'tracker', feature, 'issues');
  return withLock(repo, `frontier-${feature}`, () => {
    const { want, file } = ticketFile(issues, feature, id);
    requireCommitted(control, file);
    const before = fs.readFileSync(file, 'utf8');
    const criteria = ticketCriteria(before);
    const criterion = criteria[Number(index) - 1];
    if (!criterion) throw new UsageError(`ticket ${want} has no criterion ${index} (it has ${criteria.length}, numbered from 1)`);
    const waived = new Set(waivedCriteria(before));
    if (waived.has(criterion)) return { commit: 'already waived', criterion };
    const status = parseTicket(before).status;
    if (status !== 'in-flight') throw new Refusal(`ticket ${want} is ${status}; only an in-flight ticket's criterion is waived, against its receipt`);
    if (waived.size >= MAX_WAIVERS) throw new Refusal(`ticket ${want} already has ${waived.size} waiver; a second unmeetable criterion means the ticket is wrong, so stop it and re-plan`);
    if (criteria.every((c) => c === criterion || waived.has(c))) throw new Refusal(`waiving it would leave no criterion left in force for ticket ${want}; the ticket is wrong, so stop it and re-plan`);
    const receiptRel = path.join('runs', feature, 'tickets', `${want}.receipt.md`);
    if (!fs.existsSync(path.join(control, receiptRel))) throw new Refusal(`a waiver answers a receipt: commit ticket ${want}'s receipt at ${receiptRel} first`);
    requireCommitted(control, path.join(control, receiptRel));
    const entry = (receiptJson(fs.readFileSync(path.join(control, receiptRel), 'utf8'))?.criteria ?? [])
      .find((c) => typeof c?.criterion === 'string' && [norm(criterion), norm(withoutNote(criterion))].includes(norm(c.criterion)));
    if (!['fail', 'not-run'].includes(entry?.result)) throw new Refusal(`the committed receipt shows "${criterion}" as ${entry?.result ?? 'absent'}; only a criterion the receipt shows fail or not-run is waived`);
    let carried = '';
    if (carriedTo !== null) {
      const { want: to, file: toFile } = ticketFile(issues, feature, carriedTo);
      const target = fs.readFileSync(toFile, 'utf8');
      if (to === want || parseTicket(target).status === 'done' || !ticketCriteria(target).some((c) => norm(c) === norm(criterion))) {
        throw new Refusal(`ticket ${to} must be another open ticket that already holds "${criterion}" verbatim`);
      }
      carried = ` (carried to ${to})`;
    }
    const note = `${criterion} — ${why.trim()}${carried}`;
    return restoringOnThrow([file], () => {
      fs.writeFileSync(file, `${before.replace(/\n*$/, '\n')}**Waived:** ${note}\n`);
      const changed = [path.relative(control, file)];
      const ledger = path.join('runs', feature, 'ledger.md');
      const sha = withLock(repo, 'control', () => restoringOnThrow([path.join(control, ledger)], () => {
        if (fs.existsSync(path.join(control, ledger))) {
          appendEvent(path.join(control, ledger), 'waive', `${want} ${note}`);
          changed.push(ledger);
        }
        return commit(repo, `[${feature}] [waive] ${want} ${note}`, changed, { owner: 'waive' });
      }));
      return { commit: sha, criterion };
    });
  });
}

/** Add paths to one class of a Claims line, creating the class part if the line has none. */
function withClaims(line, kind, add) {
  const parts = line.split(';').map((p) => p.trim()).filter(Boolean);
  const at = parts.findIndex((p) => p.startsWith(`${kind}:`));
  if (at < 0) return [...parts, `${kind}: ${add.join(', ')}`].join(' ; ');
  const have = parts[at].slice(kind.length + 1).split(',').map((c) => c.trim()).filter((c) => c && c !== 'none');
  parts[at] = `${kind}: ${[...have, ...add].join(', ')}`;
  return parts.join(' ; ');
}

function dependsOn(tickets, from, to, seen = new Set()) {
  if (seen.has(from)) return false;
  seen.add(from);
  return (tickets.get(from)?.blockers ?? []).some((b) => b === to || dependsOn(tickets, b, to, seen));
}

/** A claim is a file path or a directory (with or without a trailing `/` or `/**`); a directory covers every file under it. */
export function claimCovers(claim, file) {
  const root = claimRoot(claim);
  const dir = root.endsWith('/') ? root : `${root}/`;
  return file === root || file.startsWith(dir);
}

const claimRoot = (claim) => (claim.endsWith('/**') ? claim.slice(0, -2) : claim);

function claimsOverlap(a, b) {
  return claimCovers(a, claimRoot(b)) || claimCovers(b, claimRoot(a));
}

/**
 * Criteria that are red at the base and name a path the ticket's own Claims line lists as guarded. Red at base means the
 * ticket must change what the criterion reads, and `guarded` is off limits (`merge` lands no edit under it), so the ticket
 * asks for work that cannot land. A criterion that only reads or protects the path (not red at base) is left alone.
 */
export function guardedCriteria(ticketText) {
  const { claims } = parseTicket(ticketText);
  const mine = [...claims.exclusive, ...claims['shared-regenerate']];
  const named = (criterion) => criterion.split(/[\s`'"()]+/).map((word) => word.replace(/^(?:\.\/)+/, '').replace(/[,.;:]+$/, ''))
    .filter((word) => claims.guarded.some((g) => (word.includes('/') || word === claimRoot(g)) && claimCovers(g, word)) && !mine.some((c) => claimCovers(c, word)));
  const hits = ticketCriteria(ticketText).filter((c) => /\(Red at base\b/i.test(c)).flatMap((c) => named(c).map((p) => `criterion "${c.length > 90 ? `${c.slice(0, 90)}…` : c}" is red at base and names ${p}, which its Claims line lists as guarded (off limits: \`merge\` lands no edit there); a path the ticket must change is claimed exclusive (PLAN.md stage 6)`));
  return [...new Set(hits)];
}

export function claimsBreach(ticketText, touched) {
  const { claims } = parseTicket(ticketText);
  const covered = (list, file) => list.some((c) => claimCovers(c, file));
  return {
    unclaimed: touched.filter((f) => !covered(claims.exclusive, f) && !covered(claims['shared-regenerate'], f) && !covered(claims.guarded, f)),
    guarded: touched.filter((f) => covered(claims.guarded, f) && !covered(claims.exclusive, f) && !covered(claims['shared-regenerate'], f)),
  };
}

// ------------------------------------------------------------- receipts

const CONCLUSIONS = new Set(['completed', 'partial', 'blocked', 'stuck', 'claims-breach', 'stopped']);
const RESULTS = new Set(['pass', 'fail', 'not-run']);
const QUALITY = new Set(['accurate', 'criteria-too-vague', 'criteria-wrong', 'missing-constraint', 'over-scoped']);

/**
 * The receipt in a file: the whole file as JSON, else the last ```json fence, else the object that ends the
 * message from its last column-0 `{` (a worker's final message, saved verbatim, may end in an unfenced receipt).
 */
export function receiptJson(text) {
  const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };
  const whole = parse(text);
  if (whole !== null) return whole;
  const fences = [...text.matchAll(/```json[ \t]*\n([\s\S]*?)\n```/g)];
  if (fences.length) return parse(fences.at(-1)[1]);
  const start = text.lastIndexOf('\n{');
  return start === -1 ? null : parse(text.slice(start + 1));
}

/** The full SHA a revision names, or null when it names no commit. */
function commitOf(cwd, rev) {
  const run = spawnSync('git', ['-C', cwd, 'rev-parse', '--verify', '--quiet', `${rev}^{commit}`], { encoding: 'utf8' });
  return run.status === 0 ? run.stdout.trim() : null;
}

const norm = (s) => s.replace(/\s+/g, ' ').trim().toLowerCase();
// Implementers quote a criterion without its trailing "(Red at base: …)" or "(Invariant …)" note; one such group may be dropped.
const withoutNote = (s) => s.replace(/\s*\((?:[^()]|\([^()]*\))*\)\s*$/, '');
/** Criteria a `**Waived:** <criterion verbatim> — <why>` line (written only by `goal.mjs waive`) releases from the receipt. */
const waivedCriteria = (text) => ticketCriteria(text).filter((c) => text.split('\n').some((l) => l.startsWith(`**Waived:** ${c} — `)));
const strings = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** Every checkbox line in a ticket is one acceptance criterion (local and GitHub templates alike). */
export function ticketCriteria(text) {
  return [...text.matchAll(/^\s*- \[[ xX]\] (.+)$/gm)].map((m) => m[1].trim());
}

/**
 * A worktree whose .git file is gone (removed mid-check) or a path inside one would make git
 * answer for the enclosing repo, so every git check first proves the path is its own worktree root.
 */
function notWorktreeRoot(worktree) {
  const r = spawnSync('git', ['-C', worktree, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  return r.status === 0 && fs.existsSync(worktree) && canon(r.stdout.trim()) === canon(worktree) ? null : `${worktree} is not a worktree root (removed, or a path inside one), so git cannot check it`;
}

/**
 * A contract is compiled by hand at dispatch; this checks it against the worktree and the ticket
 * before the implementer sees it, so a guessed base SHA or a drifted Claims or criterion line never ships.
 */
export function checkContract({ text, ticketText, worktree }) {
  const bad = notWorktreeRoot(worktree);
  if (bad) return { ok: false, problems: [bad] };
  const problems = [];
  const base = text.match(TICKET_BASE)?.[1];
  // The base is where goal/<slug>-t<NN> left goal/<slug>: HEAD at dispatch, still the fork point at a re-dispatch.
  const out = (args) => { const r = spawnSync('git', ['-C', worktree, ...args], { encoding: 'utf8' }); return r.status === 0 ? r.stdout.trim() : null; };
  const ticketRun = out(['rev-parse', '--abbrev-ref', 'HEAD'])?.match(/^(goal\/.+)-t\d+$/)?.[1];
  // The run branch worktreeGet cut the ticket from (runBranchOf: this call's --target-branch, else the run's registry entry).
  const slug = ticketRun?.slice('goal/'.length);
  const run = ticketRun ? runBranchOf(controlDir(worktree), slug) : null;
  const fork = run ? out(['merge-base', 'HEAD', run]) : out(['rev-parse', 'HEAD']);
  if (!/^[0-9a-f]{40}$/.test(base ?? '') || base !== fork) problems.push(`Ticket base ${base ?? '(missing)'} is not ${fork ?? 'the fork point'} (where the ticket branch left ${run ?? 'the run branch'}); paste \`git rev-parse HEAD\` output at dispatch, never type a sha`);
  if (/<fill:/.test(text)) problems.push('the contract still has <fill: …> fields; write each from files (CONTRACT.md § The contract)');
  const claims = ticketText.match(CLAIMS_LINE)?.[1];
  if (!claims) problems.push('the ticket has no **Claims:** line');
  else if (!text.includes(`- Claims: ${claims}`)) problems.push(`the contract's Claims line is not the ticket's verbatim: "${claims}"`);
  const have = new Set(ticketCriteria(text).map(norm));
  const want = ticketCriteria(ticketText);
  for (const c of want) if (!have.has(norm(c))) problems.push(`criterion missing or not verbatim: "${c}"`);
  const known = new Set(want.map(norm));
  for (const c of ticketCriteria(text)) if (!known.has(norm(c))) problems.push(`criterion not in the ticket: "${c}"`);
  // At the first dispatch the worktree is the base, so a grep criterion can be run there before any implementer trusts it.
  const probes = !problems.length && out(['rev-parse', 'HEAD']) === base ? probeCriteria(want, worktree) : { problems: [], probes: [] };
  problems.push(...probes.problems);
  return { ok: !problems.length, problems, probes: probes.probes };
}

// A criterion declares its kind in a note, never in its wording (a run's criterion "totals 0" was refused because a word
// list did not know the phrase): `(Red at base: …)` fails at the base, `(Absent: …)` asserts its search finds nothing,
// `(At commit: …)` is shown by `goal.mjs run --at`, `(Mutation: …)` by `goal.mjs run --mutation`. No note = it holds at
// the base and must still hold.
const KIND_NOTE = /\((Red at base|Absent|At commit|Mutation)\b/i;
export const criterionKind = (c) => ({ 'red at base': 'red', absent: 'absent', 'at commit': 'at-commit', mutation: 'mutation' })[c.match(KIND_NOTE)?.[1].toLowerCase()] ?? 'pin';
// ponytail: probes only a backticked grep/rg/git grep's own match.
const PROBE = /`((?:git grep|grep|rg)\s[^`]+)`/;
// The only options a probed search may carry, so none can run another program or write (rg --pre, git grep -O, in any
// bundled or abbreviated spelling): short bundles of read-only letters, and these long options. Anything else is not probed.
const SAFE_SHORT = /^-[0-9ABCEFGHILPRachilnoqrsvwx]+$/;
const SAFE_LONG = /^--(fixed-strings|extended-regexp|basic-regexp|perl-regexp|ignore-case|count|line-number|word-regexp|line-regexp|files-with-matches|files-without-match|invert-match|recursive|cached|untracked|no-index|heading|quiet|max-count=\d+|(include|exclude|glob|type)=[^=]*)?$/;
const unsafeOption = (argv) => {
  const end = argv.indexOf('--');
  return argv.slice(argv[0] === 'git' ? 2 : 1, end === -1 ? undefined : end).some((a) => a.startsWith('-') && !SAFE_SHORT.test(a) && !SAFE_LONG.test(a));
};

/**
 * The argv of a command line's first pipeline stage, as sh would split it, or null when the line needs a shell to mean
 * what it says (unquoted globs, ~, $, braces, ;, &, redirects, backticks, or a `$`, backtick or backslash inside double
 * quotes): such a criterion is checked by hand, never run here.
 */
export function firstStageArgv(line) {
  const argv = [];
  let word = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "'") {
      const close = line.indexOf("'", i + 1);
      if (close === -1) return null;
      word = (word ?? '') + line.slice(i + 1, close);
      i = close;
    } else if (ch === '"') {
      const close = line.indexOf('"', i + 1);
      if (close === -1) return null;
      const inner = line.slice(i + 1, close);
      if (/[$`\\]/.test(inner)) return null;
      word = (word ?? '') + inner;
      i = close;
    } else if (ch === '\\') {
      if (i + 1 >= line.length) return null;
      word = (word ?? '') + line[i + 1];
      i += 1;
    } else if (/\s/.test(ch) || ch === '|') {
      if (word !== null) argv.push(word);
      word = null;
      if (ch === '|') return argv;
    } else if (/[*?[\]~${}();&<>`!#]/.test(ch)) {
      return null;
    } else {
      word = (word ?? '') + ch;
    }
  }
  if (word !== null) argv.push(word);
  return argv;
}

/**
 * Run each criterion's backticked search in `worktree` (the ticket base), as argv with no shell, and only its first stage:
 * the search's own exit decides. One that errors (bad regex, missing path, missing tool) is refused, and one that matches
 * nothing is refused unless the criterion declares `(Red at base: …)` or `(Absent: …)`, since a 0-match pattern at the base is
 * mis-specified until proven otherwise. A pipeline's later stages only count or trim the matches, so they are not run.
 */
function probeCriteria(criteria, worktree) {
  const problems = [];
  const probes = [];
  for (const c of criteria) {
    const command = c.match(PROBE)?.[1];
    const argv = command ? firstStageArgv(command) : null;
    if (!argv || unsafeOption(argv)) continue;
    const r = spawnSync(argv[0], argv.slice(1), { cwd: worktree, encoding: 'utf8', timeout: 30_000, maxBuffer: 1 << 28 });
    const exit = r.error ? 127 : r.status;
    const lines = (r.stdout ?? '').split('\n').filter(Boolean).length;
    probes.push({ criterion: c, command, exit, lines });
    if (exit === null || exit > 1) {
      problems.push(`criterion "${c}": \`${command}\` fails at the ticket base (exit ${exit ?? r.signal}: ${(r.error?.message ?? r.stderr ?? '').trim().split('\n')[0]}); fix the pattern or path in the ticket`);
    } else if (exit === 1 && criterionKind(c) === 'pin') {
      problems.push(`criterion "${c}": \`${command}\` matches nothing at the base and the criterion declares neither \`(Red at base: …)\` nor \`(Absent: …)\`, so the pattern is mis-specified until proven otherwise; add the note that is true, or fix the pattern`);
    }
  }
  return { problems, probes };
}

/**
 * Probe every ticket not yet dispatched (or just `id`) on the run branch head (PLAN.md 6b), while its criteria can still
 * be edited: the same search `contract` runs at dispatch, when they are frozen. Read-only.
 */
export function probe(repo, feature, id = null) {
  assertSlug(feature);
  const control = requireControl(repo);
  const run = readJson(path.join(control, 'runs', feature, 'worktrees.json')).run;
  if (run?.state !== 'active' || !run.path || !fs.existsSync(run.path)) throw new Refusal(`${feature} has no active run worktree to probe in; \`goal.mjs worktree get ${feature}\``);
  const { tickets } = readTickets(path.join(control, 'tracker', feature, 'issues'));
  const want = id === null ? null : ticketId(String(id));
  if (id !== null && !want) throw new UsageError(`ticket number must be digits, got ${id}`);
  // Ticket worktrees are cut from the run branch, not from files on disk: probe only what that branch holds.
  if (git(run.path, ['status', '--porcelain'])) throw new Refusal(`the run worktree ${run.path} has uncommitted changes, and tickets are cut from ${run.branch}, not from them; commit or discard them, then probe`);
  const on = git(run.path, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (on !== run.branch) throw new Refusal(`the run worktree ${run.path} is on ${on}, not ${run.branch}; switch it back, then probe`);
  const rows = [...tickets].filter(([n, t]) => (want ? n === want : ['blocked', 'ready-for-agent'].includes(t.status)))
    .map(([n, t]) => ({ id: n, ...probeCriteria(ticketCriteria(fs.readFileSync(t.file, 'utf8')), run.path) }));
  if (want && !rows.length) throw new Refusal(`no ticket ${id} in tracker/${feature}/issues`);
  return { ok: rows.every((r) => !r.problems.length), at: git(run.path, ['rev-parse', 'HEAD']), tickets: rows };
}

/** The newest `[<feature>] ticket NN → in-flight` commit of a ticket file (written only by take/status), or null. */
function dispatchCommit(root, rel, feature, id) {
  const dispatched = `[${feature}] ticket ${id} → in-flight`;
  return spawnSync('git', ['-C', root, 'log', '--format=%H %s', '--', rel], { encoding: 'utf8' }).stdout.split('\n').find((line) => line.slice(41) === dispatched)?.slice(0, 40) ?? null;
}

/**
 * Why an in-flight ticket is not untouched (so it cannot be un-dispatched), or null: a worker has committed on its
 * branch, left its tree dirty, written a status file or a receipt, or is running a command there.
 */
function touched(control, feature, want) {
  const tickets = path.join(control, 'runs', feature, 'tickets');
  for (const kind of ['status', 'receipt']) if (fs.existsSync(path.join(tickets, `${want}.${kind}.md`))) return `it has a ${kind} file (tickets/${want}.${kind}.md)`;
  const wt = readJson(path.join(control, 'runs', feature, 'worktrees.json'))[`t${want}`];
  if (wt?.state !== 'active' || !wt.path || !fs.existsSync(wt.path)) return null;
  const busy = liveWriter(wt.path);
  if (busy) return `its worktree has ${busyWith(busy)}`;
  if (git(wt.path, ['status', '--porcelain'])) return `its worktree ${wt.path} has uncommitted changes`;
  const base = committedText(control, path.join('runs', feature, 'tickets', `${want}.goal.md`))?.match(TICKET_BASE)?.[1];
  const head = git(wt.path, ['rev-parse', 'HEAD']);
  return base && head !== base ? `its branch has commits past the ticket base (${head.slice(0, 12)})` : null;
}

/**
 * What a ticket may have become since its dispatch, read from history so a raw `git commit` cannot slip past it:
 * a dispatched status has a dispatch commit (`[<feature>] ticket NN → in-flight`, written only by take/status), the
 * criteria are the dispatched ones, and the Claims line is the dispatched one plus its `**Claims amended:**` lines.
 */
export function sinceDispatch(ticketPath) {
  const file = fs.realpathSync.native(ticketPath);
  const top = spawnSync('git', ['-C', path.dirname(file), 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  if (top.status !== 0) return [];
  const root = fs.realpathSync.native(top.stdout.trim());
  const rel = path.relative(root, file);
  const text = fs.readFileSync(file, 'utf8');
  const status = parseTicket(text).status;
  const [, feature, raw] = rel.split(path.sep).join('/').match(/^tracker\/([^/]+)\/issues\/(\d+)/) ?? [];
  const id = ticketId(raw ?? '');
  const sha = dispatchCommit(root, rel, feature, id);
  if (!sha) return FROZEN.has(status) ? [`ticket ${id} is ${status} but has no "[${feature}] ticket ${id} → in-flight" commit; a ticket enters in-flight only through goal.mjs take or status`] : [];
  const was = git(root, ['show', `${sha}:${rel}`]);
  const problems = [];
  const before = ticketCriteria(was).map(norm);
  const after = ticketCriteria(text).map(norm);
  const criteriaDrift = [...after.filter((c) => !before.includes(c)).map((c) => `+"${c}"`), ...before.filter((c) => !after.includes(c)).map((c) => `-"${c}"`)];
  if (criteriaDrift.length) problems.push(`criteria changed since dispatch (${sha.slice(0, 8)}): ${criteriaDrift.join(', ')}; a dispatched ticket never gains or loses one: restore them, put new work in a new ticket, and waive a proven-wrong one with \`goal.mjs waive\``);
  const then = parseTicket(was).claims;
  const now = parseTicket(text).claims;
  // An amendment already in the dispatched text is in its Claims line (a re-plan may have dropped its paths since):
  // only the lines added after this dispatch count, each copy once.
  const dispatched = was.split('\n').filter((l) => l.startsWith('**Claims amended:** '));
  for (const [line, paths, kind] of text.matchAll(/^\*\*Claims amended:\*\* \+(.+?) \((exclusive|shared-regenerate)\): .*$/gm)) {
    const i = dispatched.indexOf(line);
    if (i === -1) then[kind].push(...paths.split(', '));
    else dispatched.splice(i, 1);
  }
  for (const kind of Object.keys(now)) {
    const want = new Set(then[kind].filter((c) => c !== 'none'));
    const have = new Set(now[kind].filter((c) => c !== 'none'));
    const drift = [...[...have].filter((c) => !want.has(c)).map((c) => `+${c}`), ...[...want].filter((c) => !have.has(c)).map((c) => `-${c}`)];
    if (drift.length) problems.push(`${kind} claims changed since dispatch (${sha.slice(0, 8)}) other than by goal.mjs claim: ${drift.join(', ')}; restore the line, then add paths with \`goal.mjs claim\` (BUILD.md § Claims amendment)`);
  }
  return problems;
}

const ORC_DISPATCH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'to-orc', 'scripts', 'orc-dispatch.mjs');

/** A ticket's to-orc run directory, one per ticket: its worker, cycles and budget live there and nowhere else. */
export const orcRunDir = (repo, feature, id) => path.join(git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']), 'to-orc', feature, `t${ticketId(String(id))}`);

/**
 * The only way a pi worker gets a ticket (BUILD.md § Implementer backend): the ticket is in flight through take/status, its committed
 * contract passes the contract check and the since-dispatch check, and to-orc runs in the ticket's own run directory,
 * so its cycle cap is the ticket's repair budget. `--poll` only reads, so it skips the checks.
 */
export function dispatch(repo, feature, id, worktree, orcArgs) {
  if (orcArgs.some((a) => a === '--run-dir' || a === '--repo')) throw new UsageError('dispatch sets --run-dir and --repo itself');
  const control = requireControl(repo);
  const runDir = orcRunDir(repo, feature, id);
  const poll = orcArgs.includes('--poll');
  if (!poll) {
    if (readRegistry(control).find((r) => r.slug === feature)?.helpers === 'none') {
      throw new Refusal(`${feature} was registered with --no-helpers; implement this ticket in the current session`);
    }
    const { want, file } = ticketFile(path.join(control, 'tracker', feature, 'issues'), feature, id);
    const ticketText = fs.readFileSync(file, 'utf8');
    if (parseTicket(ticketText).status !== 'in-flight') throw new Refusal(`ticket ${want} is ${parseTicket(ticketText).status}; \`goal.mjs take\` puts it in flight first`);
    const contract = path.join(control, 'runs', feature, 'tickets', `${want}.goal.md`);
    if (!fs.existsSync(contract)) throw new Refusal(`ticket ${want} has no contract at ${path.relative(control, contract)}`);
    requireCommitted(control, contract);
    // BUILD.md § The implementer brief: the brief is this ticket's contract plus fixed text, so a brief copied
    // from another ticket (its contract inside) never reaches a worker.
    const at = orcArgs.indexOf('--brief');
    const phase = orcArgs.includes('--phase') ? orcArgs[orcArgs.indexOf('--phase') + 1] : null;
    if (phase === 'implement' && at !== -1 && fs.existsSync(orcArgs[at + 1] ?? '')) {
      const contractRel = path.relative(control, contract);
      const brief = fs.readFileSync(orcArgs[at + 1], 'utf8');
      if (!brief.includes(fs.readFileSync(contract, 'utf8').trim())) {
        throw new Refusal(`brief ${orcArgs[at + 1]} does not carry ${contractRel} verbatim; build the brief from that file (BUILD.md § The implementer brief)`);
      }
      // One brief merged for several tickets carries each contract, so the check above passes it for all of them.
      const tickets = path.dirname(contract);
      const other = fs.readdirSync(tickets).find((f) => /^\d+\.goal\.md$/.test(f) && f !== path.basename(contract) && brief.includes(fs.readFileSync(path.join(tickets, f), 'utf8').trim()));
      if (other) throw new Refusal(`brief ${orcArgs[at + 1]} also carries ${path.relative(control, path.join(tickets, other))}; one brief per ticket, its own contract only (BUILD.md § The implementer brief)`);
    }
    const problems = [...checkContract({ text: fs.readFileSync(contract, 'utf8'), ticketText, worktree }).problems, ...sinceDispatch(file)];
    if (problems.length) throw new Refusal(`ticket ${want} is not dispatchable: ${problems.join('; ')}`);
  }
  const run = spawnSync(process.execPath, [ORC_DISPATCH, ...orcArgs, '--run-dir', runDir, ...(poll ? [] : ['--repo', worktree])], { stdio: 'inherit' });
  if (run.error) throw run.error;
  return run.status ?? 1;
}

/** NOW's `- <name>: …` line in a run's ledger, or `none`. */
function nowField(control, slug, name) {
  const ledger = path.join(control, 'runs', slug, 'ledger.md');
  const now = fs.existsSync(ledger) ? fs.readFileSync(ledger, 'utf8').split(/^## /m).find((s) => s.startsWith('NOW')) ?? '' : '';
  return now.match(new RegExp(`^- ${name}:[ \\t]*(.*)$`, 'm'))?.[1]?.trim() || 'none';
}

/** An in-flight ticket's committed tracker text, refusing one that is not committed or not in flight. */
function inFlightTicket(control, feature, id) {
  const { want, file } = ticketFile(path.join(control, 'tracker', feature, 'issues'), feature, id);
  const text = committedText(control, path.relative(control, file));
  if (text === null) throw new Refusal(`${path.relative(control, file)} is not committed`);
  const t = parseTicket(text);
  if (t.status !== 'in-flight') throw new Refusal(`ticket ${want} is ${t.status}; \`goal.mjs take ${feature} <free slots>\` puts it in flight first`);
  return { want, file, text, ticket: t };
}

/**
 * Draft an in-flight ticket's contract (CONTRACT.md § The contract) at its first dispatch: get its worktree, then write every
 * field files decide byte for byte (tracker path, worktree and branch, the Ticket base from git, criteria and Claims verbatim,
 * capability, owner decisions from log.md, NOW's commands, per-worktree and budgets lines, status file), so no orchestrator
 * types a sha or re-escapes a criterion. Judgment fields are `<fill: …>`, which `contract` refuses until written. An existing
 * contract is kept (a re-dispatch reuses it). Commits the draft.
 */
export function prepareTicket(repo, feature, id) {
  assertSlug(feature);
  const control = requireControl(repo);
  const { want, file, text, ticket } = inFlightTicket(control, feature, id);
  const worktree = worktreeGet(repo, feature, want);
  const rel = path.join('runs', feature, 'tickets', `${want}.goal.md`);
  if (fs.existsSync(path.join(control, rel))) return { contract: path.join(control, rel), worktree, drafted: false };
  const entry = readRegistry(control).find((r) => r.slug === feature);
  const logFile = path.join(control, 'runs', feature, 'log.md');
  const decisions = fs.existsSync(logFile) ? ownerDecisions(fs.readFileSync(logFile, 'utf8')) : [];
  const branch = git(worktree, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const body = [
    `# Goal: ${want} ${text.match(/^# (.+)$/m)?.[1]?.trim().replace(new RegExp(`^${want}[:.)]?\\s+`), '') ?? `ticket ${want}`}`,
    '', '## Outcome', '<fill: one bounded outcome, from the ticket\'s "What to build">',
    '', '## Current state',
    `- Ticket: ${file}`,
    `- Worktree / branch: ${worktree} on ${branch}`,
    `- Ticket base: ${git(worktree, ['rev-parse', 'HEAD'])}`,
    '- Evidenced complete: <fill: what already holds at the base, with the command that shows it, or none>',
    '- Known gaps: <fill: what is red at the base (the 6b gate\'s observations)>',
    `- Existing failures: ${nowField(control, feature, 'quarantine')}`,
    '', '## Execution order', '<fill: the shortest seam-first path: which seam\'s test goes red first, then what>',
    '', '## Completion criteria', ...ticketCriteria(text).map((c) => `- [ ] ${c}`),
    '', '## Constraints',
    `- Claims: ${text.match(CLAIMS_LINE)[1]}; a needed path outside them, or under \`guarded\` (off limits), → stop before editing it, return \`claims-breach\` naming every forced path (BUILD.md § The implementer brief, rule 5)`,
    // Copied when the ticket states them (`**Tier:** N`, `**Seam:** …`), never retyped: a run filled these by script and truncated them.
    `- Capability: ${ticket.capability}; defensive tier: ${text.match(/^\*\*(?:Defensive )?Tier:\*\* ([0-3])\b/mi)?.[1] ?? '<fill: 0–3, from the ticket>'}`,
    `- Seams: ${text.match(/^\*\*Seams?:\*\* (.+)$/mi)?.[1].trim() ?? '<fill: agreed seams from the spec\'s Testing Decisions>'}; no test at an unagreed seam`,
    '- Commit on the ticket branch only; no push, PR, merge, tracker edit, or other external effect unless listed here: <fill: grants from the objective, or none>',
    '- Leave the worktree clean at return: every change committed, nothing stray',
    '- Rules: BUILD.md § The implementer brief, rules 1–8',
    `- Owner decisions: ${decisions.length ? '' : 'none'}`, ...decisions.map((d) => `  ${d}`),
    '', '## Context',
    `- State folder: ${control} (every runs/… path here is under it, not in your worktree)`,
    `- Spec: runs/${feature}/spec.md   Notes: runs/${feature}/notes/   Glossary: GLOSSARY.md`,
    `- Commands: ${nowField(control, feature, 'commands')}`,
    `- Per-worktree: ${nowField(control, feature, 'per-worktree')} (NN = ${want}, run_id = ${entry?.run_id ?? '?'})`,
    `- Budget: ${nowField(control, feature, 'budgets')}`,
    `- Status file: runs/${feature}/tickets/${want}.status.md   Ledger: runs/${feature}/ledger.md   Decisions: runs/${feature}/log.md`,
    `- Heartbeat (rule 8): write the status file, then \`node ${path.join(ROOT, 'scripts', 'goal.mjs')} commit -m "[${feature}] t${want} status" ${path.join(control, 'runs', feature, 'tickets', `${want}.status.md`)}\``,
    '',
  ].join('\n');
  fs.mkdirSync(path.dirname(path.join(control, rel)), { recursive: true });
  const sha = writeAndCommit(repo, control, `[${feature}] ticket ${want} contract drafted`, { [rel]: body });
  return { contract: path.join(control, rel), worktree, drafted: true, commit: sha };
}

/** The `## <heading>` section of a markdown file, heading line included, up to the next heading of the same or higher level. */
function section(file, heading) {
  const text = fs.readFileSync(file, 'utf8');
  const at = text.search(new RegExp(`^## ${heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b.*$`, 'm'));
  if (at === -1) throw new Error(`${path.relative(ROOT, file)} has no "## ${heading}" section`);
  const rest = text.slice(at);
  const end = rest.slice(3).search(/^#{1,2} /m);
  return (end === -1 ? rest : rest.slice(0, end + 3)).trim();
}

/**
 * The implementer brief for an in-flight ticket (BUILD.md § The implementer brief), assembled from files: the committed
 * contract (which `contract` must pass), the implement skill, PITFALLS.md, the brief's rules, the receipt format and the
 * subagent contract, in that order. Written to <state>/tmp/<feature>/<NN>.brief.md; refused past MAX_BRIEF_BYTES, which
 * means the docs it is built from outgrew their budget, never that the brief may be trimmed by hand.
 */
export function brief(repo, feature, id) {
  assertSlug(feature);
  const control = requireControl(repo);
  const { want, text } = inFlightTicket(control, feature, id);
  const rel = path.join('runs', feature, 'tickets', `${want}.goal.md`);
  const contract = committedText(control, rel);
  if (contract === null) throw new Refusal(`ticket ${want} has no committed contract; \`goal.mjs prepare-ticket ${feature} ${want}\` drafts it`);
  const worktree = readJson(path.join(control, 'runs', feature, 'worktrees.json'))[`t${want}`]?.path;
  // Recover first, never resend: a worker still on the ticket, or a receipt that already lands, is not answered by a second worker.
  const busy = liveWriter(worktree);
  if (busy) throw new Refusal(`ticket ${want}'s worktree has ${busyWith(busy)}: a worker is still on it, and a second worker would write beside it (BUILD.md § Stuck detection)`);
  const checked = worktree && fs.existsSync(worktree) ? checkContract({ text: contract, ticketText: text, worktree }) : { problems: [`ticket ${want} has no active worktree`] };
  if (checked.problems.length) throw new Refusal(`ticket ${want}'s contract does not pass: ${checked.problems.join('; ')}`);
  const implement = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'matt.mjs'), 'resolve', 'implement'], { encoding: 'utf8' });
  if (implement.status !== 0) throw new Error(`matt.mjs resolve implement failed: ${implement.stderr.trim()}`);
  const doc = (name) => path.join(ROOT, 'to-auto', name);
  const parts = [
    contract.trim(),
    `# The implement skill\n\n${fs.readFileSync(implement.stdout.trim(), 'utf8').trim()}`,
    fs.readFileSync(doc('PITFALLS.md'), 'utf8').trim(),
    section(doc('BUILD.md'), 'The implementer brief'),
    section(doc('CONTRACT.md'), 'The receipt'),
    section(doc('LEDGER.md'), 'Subagent contract'),
  ];
  // The contract stays verbatim (dispatch checks it); the pasted doc text names the scripts by a placeholder a worker cannot run.
  const goal = path.join(ROOT, 'scripts', 'goal.mjs');
  const commands = [
    '# Commands, as you type them',
    `- \`ROOT\` is ${ROOT}. goal.mjs is \`node ${goal}\`; it takes its repo from the directory it runs in, so run it from your worktree${worktree ? ` (${worktree})` : ''}.`,
    `- A validation: \`node ${goal} run -- <command>\`. Its first and last line is \`log: "<path>"\`: that path is what the receipt cites. \`node ${goal}\` alone prints every command.`,
    '- Never `git checkout` or `git switch` in a checkout that is not your worktree. Another commit\'s file is `git show <sha>:<path>`.',
  ].join('\n');
  const out = `${[parts[0], ...parts.slice(1).map((part) => part.replaceAll('ROOT/', `${ROOT}/`)), commands].join('\n\n---\n\n')}\n`;
  if (Buffer.byteLength(out) > MAX_BRIEF_BYTES) throw new Refusal(`the brief for ticket ${want} is ${Buffer.byteLength(out)} bytes, past ${MAX_BRIEF_BYTES}: the docs it is built from grew past their budget; shorten them (goal-docs.test.mjs caps them), never the brief by hand`);
  const file = path.join(control, 'tmp', feature, `${want}.brief.md`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, out);
  return { brief: file, bytes: Buffer.byteLength(out) };
}

/**
 * Land one ticket on the run branch (BUILD.md step 5), the whole merger as one transaction under the `merge` lock: the committed
 * receipt passes the receipt check against the ticket worktree and its contract's base; the diff stays inside the claims;
 * the ticket branch rebases onto the run head (a conflict stops here, rebase in progress, for § Merge conflicts; a rebase
 * that changed the change needs a fresh receipt); the run branch fast-forwards; the suite (`check`, else `check-command`)
 * runs on the result through `goal.mjs run`, and a red suite resets the run branch and lands nothing; then the ticket goes
 * done with the landed range, its worktree is returned and its branch deleted.
 */
export function mergeTicket(repo, feature, id, { check = null } = {}) {
  assertSlug(feature);
  const control = requireControl(repo);
  // Its own lock name: runs take `integration` for their suites, and a landing queued behind a 30-minute suite timed out.
  return withLock(repo, 'merge', () => {
    const { want, file, text } = inFlightTicket(control, feature, id);
    const records = readJson(path.join(control, 'runs', feature, 'worktrees.json'));
    const run = records.run;
    const wt = records[`t${want}`];
    if (run?.state !== 'active' || !run.path || !fs.existsSync(run.path)) throw new Refusal(`${feature} has no active run worktree (gc returns a stopped or stale run's clean worktrees); \`goal.mjs worktree get ${feature}\` cuts it again from its branch`);
    if (wt?.state !== 'active' || !wt.path || !fs.existsSync(wt.path)) throw new Refusal(`ticket ${want} has no active worktree; \`goal.mjs prepare-ticket ${feature} ${want}\` cuts it again from its branch and keeps the contract`);
    // Checked before the rebase; a command started in the ticket worktree during the suite keeps the worktree after the landing.
    const busy = liveWriter(wt.path);
    if (busy) throw new Refusal(`ticket ${want}'s worktree has ${busyWith(busy)}: its worker is still validating, so a receipt is not its last word; land it when that ends`);
    const contract = committedText(control, path.join('runs', feature, 'tickets', `${want}.goal.md`));
    const base = contract?.match(TICKET_BASE)?.[1];
    if (!base) throw new Refusal(`ticket ${want} has no committed contract with a Ticket base`);
    const receiptRel = path.join('runs', feature, 'tickets', `${want}.receipt.md`);
    const receipt = committedText(control, receiptRel);
    if (receipt === null) throw new Refusal(`ticket ${want}'s receipt is not committed at ${receiptRel}; save the implementer's final message there verbatim and \`goal.mjs commit\` it`);
    const drift = sinceDispatch(file);
    if (drift.length) throw new Refusal(`ticket ${want} does not land: ${drift.join('; ')}`);
    const checked = checkReceipt({ text: receipt, worktree: wt.path, base, ticketText: text });
    if (!checked.ok || checked.conclusion !== 'completed') throw new Refusal(`ticket ${want}'s receipt does not land: ${[...checked.problems, ...(checked.conclusion === 'completed' ? [] : [`conclusion is ${checked.conclusion}`])].join('; ')} (BUILD.md § Stuck detection, or § Claims amendment for claims-breach)`);
    // --no-renames: a rename lists only its destination, so moving an unclaimed file into a claimed folder hid the deletion.
    const touched = git(wt.path, ['diff', '--name-only', '--no-renames', `${base}...HEAD`]).split('\n').filter(Boolean);
    const breach = claimsBreach(text, touched);
    if (breach.unclaimed.length || breach.guarded.length) throw new Refusal(`ticket ${want} touched ${[...breach.unclaimed.map((f) => `${f} (unclaimed)`), ...breach.guarded.map((f) => `${f} (guarded)`)].join(', ')}: an unclaimed edit, so it does not land (BUILD.md step 5.1)${breach.guarded.length ? `; \`guarded\` in a Claims line means off limits: ${grantHint(feature, breach.guarded)}; then \`goal.mjs claim ${feature} ${want} exclusive ${breach.guarded.join(' ')} -- <why>\` and merge again` : ''}`);
    const ungranted = touched.filter((f) => NEEDS_GRANT.has(guardedKind(f)) && !grantFor(readRegistry(control).find((r) => r.slug === feature), f));
    if (ungranted.length) throw new Refusal(`ticket ${want} changed ${ungranted.join(', ')} (CI or migration) with no grant, so it does not land: ${grantHint(feature, ungranted)}; then merge again`);
    if (git(run.path, ['status', '--porcelain'])) throw new Refusal(`the run worktree ${run.path} has uncommitted changes; commit or discard them before a merge`);
    // In supervisor mode the run worktree is the owner's checkout: on another branch there, the fast-forward would land the ticket on it.
    const on = git(run.path, ['rev-parse', '--abbrev-ref', 'HEAD']);
    if (on !== run.branch) throw new Refusal(`the run worktree ${run.path} is on ${on}, not ${run.branch}; switch it back before a merge`);
    // Before the rebase: a refusal after it would leave a rebased head the receipt no longer names.
    const command = check ?? discoverCheck(run.path, readRegistry(control).find((r) => r.slug === feature)?.objective ?? '').command;
    if (!command) throw new Refusal(`no suite to run after the merge: pass --check <command> (NOW's commands: suite=…); nothing landed`);
    const before = git(run.path, ['rev-parse', 'HEAD']);
    const oldHead = git(wt.path, ['rev-parse', 'HEAD']);
    const oldPatch = patchId(wt.path, base, oldHead);
    const rebase = spawnSync('git', ['-C', wt.path, 'rebase', '--quiet', run.branch], { encoding: 'utf8' });
    if (rebase.status !== 0) throw new Refusal(`rebasing ${wt.branch} onto ${run.branch} conflicts; resolve it in ${wt.path} per BUILD.md § Merge conflicts, get a fresh receipt at the rebased head, then merge again:\n${(rebase.stdout + rebase.stderr).trim()}`);
    const head = git(wt.path, ['rev-parse', 'HEAD']);
    if (head !== oldHead && patchId(wt.path, before, head) !== oldPatch) throw new Refusal(`the rebase onto ${run.branch} changed ticket ${want}'s change; get a fresh receipt at ${head.slice(0, 12)} before it lands`);
    git(run.path, ['merge', '--quiet', '--ff-only', wt.branch]);
    // --keep, never --hard: in supervisor mode the run worktree is the owner's checkout, and an edit made there while the
    // suite ran is theirs. A reset that would overwrite one refuses instead, and says so.
    const undo = (why) => {
      const reset = spawnSync('git', ['-C', run.path, 'reset', '--quiet', '--keep', before], { encoding: 'utf8' });
      if (reset.status !== 0) throw new Refusal(`${why}; resetting ${run.branch} back to ${before.slice(0, 12)} would overwrite uncommitted edits in ${run.path}, so it is still at the merged head: commit or move those edits, then \`git -C ${run.path} reset --keep ${before.slice(0, 12)}\` (${reset.stderr.trim()})`);
      throw new Refusal(`${why}; ${run.branch} is back at ${before.slice(0, 12)} and ticket ${want} stays in flight`);
    };
    let suite;
    try {
      // Marked in the ticket's worktree: a landing suite longer than the idle limit is work on that ticket.
      suite = markedLive(wt.path, () => runLogged(run.path, command));
    } catch (error) {
      undo(`the suite could not run on the merged run branch: ${error.message}`);
    }
    const waited = suite.exit !== 0 && fs.readFileSync(suite.log.path, 'utf8').match(/^error: (lock \S+ still held after \d+s)/m)?.[1];
    if (waited) undo(`the suite never ran: ${waited} (a worker holds the lock \`--check\` waits on); nothing failed, so this is no stuck signal: merge again when the lock is free`);
    if (suite.exit !== 0) undo(`the suite failed on the merged run branch (exit ${suite.exit}, log ${suite.log.path}) (BUILD.md § Stuck detection)`);
    const after = git(run.path, ['rev-parse', 'HEAD']);
    let status;
    try {
      status = setStatus(repo, feature, want, 'done', { landed: `${before}..${after}` });
    } catch (error) {
      undo(`ticket ${want} could not be marked done: ${error.message}`);
    }
    // The ticket has landed: a worktree that cannot go back yet (a command started in it during the suite) is reported, never a failed merge.
    let returned;
    try {
      returned = worktreeReturn(repo, feature, want);
      git(run.path, ['branch', '--quiet', '-d', wt.branch]);
    } catch (error) {
      returned = `kept: ${error.message}; then \`goal.mjs worktree return ${feature} ${want}\``;
    }
    event(repo, feature, 'merge', `t${want} landed ${before.slice(0, 12)}..${after.slice(0, 12)}; suite exit 0 (${suite.log.sha256.slice(0, 12)})`);
    return { ticket: want, landed: `${before}..${after}`, suite: { command, log: suite.log }, status, worktree: returned };
  });
}

/**
 * An implementer's receipt is a claim; this checks it against what git and the ticket say.
 * Git is consulted only when `worktree` is given, the ticket only when `ticketText` is.
 */
export function checkReceipt({ text, worktree = null, base = null, ticketText = null }) {
  const r = receiptJson(text);
  if (!r || typeof r !== 'object' || Array.isArray(r)) return { ok: false, problems: ['no receipt: neither the file nor a ```json fence in it is a JSON object'] };
  const problems = [];
  for (const field of ['ticket', 'ticket_base', 'head']) if (typeof r[field] !== 'string' || !r[field]) problems.push(`${field} must be a non-empty string`);
  if (!CONCLUSIONS.has(r.conclusion)) problems.push(`conclusion must be one of ${[...CONCLUSIONS].join(' | ')}, got ${JSON.stringify(r.conclusion)}`);
  for (const field of ['changed_files', 'not_validated', 'blockers', 'external_effects']) if (!strings(r[field])) problems.push(`${field} must be an array of strings`);
  if (typeof r.worktree_clean !== 'boolean') problems.push('worktree_clean must be true or false');
  if (!r.review || !Number.isInteger(r.review.cited_fixed) || !strings(r.review.leads)) problems.push('review must be { cited_fixed: <integer>, leads: [<string>] }');
  if (r.contract_quality !== undefined && r.contract_quality !== null && !QUALITY.has(r.contract_quality)) problems.push(`contract_quality must be one of ${[...QUALITY].join(' | ')}`);
  const validation = Array.isArray(r.validation) ? r.validation : [];
  if (!Array.isArray(r.validation) || validation.some((v) => typeof v?.command !== 'string' || !Number.isInteger(v?.exit))) problems.push('validation must be an array of { command, exit: <integer>, summary, log: { path, sha256 } }');
  // A repair round answers review findings beside the ticket's own criteria, never instead of them (CONTRACT.md § The receipt).
  const repairs = r.repairs === undefined ? [] : r.repairs;
  const repairsOk = Array.isArray(repairs) && repairs.every((x) => typeof x?.finding === 'string' && RESULTS.has(x?.result) && (x.result === 'not-run' || (typeof x.evidence === 'string' && x.evidence.trim())));
  if (!repairsOk) problems.push('repairs must be an array of { finding, result: pass | fail | not-run, evidence }; it is [] outside a repair round, and a fix from the implementer\'s own review counts in review.cited_fixed');
  const criteria = Array.isArray(r.criteria) ? r.criteria : [];
  if (!Array.isArray(r.criteria)) problems.push('criteria must be an array');
  for (const c of criteria) {
    if (typeof c?.criterion !== 'string' || !RESULTS.has(c?.result)) problems.push(`criterion ${JSON.stringify(c?.criterion)} needs a result of pass | fail | not-run`);
    else if (c.result !== 'not-run' && (typeof c.evidence !== 'string' || !c.evidence.trim())) problems.push(`criterion "${c.criterion}" has a ${c.result} result with no evidence`);
  }
  // A partial receipt whose every miss is a criterion the ticket waived (`goal.mjs waive`) counts as completed.
  const waived = ticketText === null ? new Set() : new Set(waivedCriteria(ticketText));
  const entry = (want) => criteria.find((c) => typeof c?.criterion === 'string' && [norm(want), norm(withoutNote(want))].includes(norm(c.criterion)));
  const byWaiver = r.conclusion === 'partial' && waived.size > 0 && ticketCriteria(ticketText).every((w) => waived.has(w) || entry(w)?.result === 'pass');
  const completed = r.conclusion === 'completed' || byWaiver;
  if (['blocked', 'stuck', 'claims-breach'].includes(r.conclusion) && strings(r.blockers) && !r.blockers.length) problems.push(`a ${r.conclusion} receipt must name its reason in blockers`);
  if (completed) {
    if (!byWaiver && strings(r.blockers) && r.blockers.length) problems.push('a completed receipt cannot carry blockers');
    if (!validation.length) problems.push('a completed receipt needs at least one validation command');
    if (r.worktree_clean === false) problems.push('a completed receipt needs a clean worktree');
    if (repairsOk) for (const x of repairs) if (x.result !== 'pass') problems.push(`repair "${x.finding}" is ${x.result}, so the receipt cannot be completed`);
  }

  if (ticketText !== null) {
    const byText = new Map();
    for (const c of criteria.filter((x) => typeof x?.criterion === 'string')) {
      if (byText.has(norm(c.criterion))) problems.push(`receipt criterion "${c.criterion}" appears more than once`);
      byText.set(norm(c.criterion), c);
    }
    const wanted = ticketCriteria(ticketText);
    if (completed && !wanted.length) problems.push('the ticket has no acceptance criteria (checkbox lines), so nothing can show it completed');
    else if (completed && wanted.every((w) => waived.has(w))) problems.push('every ticket criterion is waived, so nothing shows it completed');
    for (const want of wanted) {
      const got = byText.get(norm(want)) ?? byText.get(norm(withoutNote(want)));
      if (waived.has(want)) continue;
      if (!got) problems.push(`ticket criterion "${want}" has no entry in the receipt`);
      else if (completed && got.result !== 'pass') problems.push(`ticket criterion "${want}" is ${got.result}, so the receipt cannot be completed`);
    }
    const known = new Set(wanted.flatMap((w) => [norm(w), norm(withoutNote(w))]));
    for (const c of byText.values()) if (!known.has(norm(c.criterion))) problems.push(`receipt criterion "${c.criterion}" is not in the ticket`);
  }

  const bad = worktree !== null && notWorktreeRoot(worktree);
  if (bad) problems.push(bad);
  else if (worktree !== null) {
    const head = git(worktree, ['rev-parse', 'HEAD']);
    if (r.head !== head) problems.push(`head ${r.head} is not the worktree HEAD ${head}`);
    if (base !== null && (!r.ticket_base || commitOf(worktree, r.ticket_base) !== commitOf(worktree, base))) {
      problems.push(`ticket_base ${r.ticket_base} is not the dispatch base ${base}`);
    }
    if (base !== null && strings(r.changed_files)) {
      // --no-renames, as the claims gate reads it: a rename is its old path deleted and its new one added, whatever diff.renames says.
      const actual = git(worktree, ['diff', '--name-only', '--no-renames', `${base}...HEAD`]).split('\n').filter(Boolean).sort();
      const claimed = [...new Set(r.changed_files)].sort();
      if (actual.join('\n') !== claimed.join('\n')) problems.push(`changed_files [${claimed.join(', ')}] differ from git diff --name-only --no-renames ${base}...HEAD [${actual.join(', ')}]`);
    }
    const dirty = git(worktree, ['status', '--porcelain']) !== '';
    if (typeof r.worktree_clean === 'boolean' && r.worktree_clean === dirty) problems.push(`worktree_clean is ${r.worktree_clean} but git status says the worktree is ${dirty ? 'dirty' : 'clean'}`);
    if (completed) for (const v of validation) problems.push(...runLogProblems(worktree, v, head));
    if (completed && !problems.length) {
      const footers = validation.map((v) => ({ v, footer: logFooter(canon(v.log.path)) }));
      // A criterion that declares how it is shown needs that kind of log among the validations.
      const kinds = new Set(ticketText === null ? [] : ticketCriteria(ticketText).filter((c) => !waived.has(c)).map(criterionKind));
      if (kinds.has('mutation') && !footers.some((f) => f.footer?.mutation && f.footer.exit !== 0)) problems.push('the ticket has a `(Mutation: …)` criterion but no validation is a `goal.mjs run --mutation <patch> -- <command>` log that failed: a mutant is shown killed by the test failing against the patched tree');
      if (kinds.has('at-commit') && !footers.some((f) => f.footer?.at)) problems.push('the ticket has an `(At commit: …)` criterion but no validation is a `goal.mjs run --at <commit> -- <command>` log');
      // tmp/<slug> is deleted when the run closes: a script run from there is evidence only if its log kept the text.
      const scratch = path.join(controlDir(worktree), 'tmp') + path.sep;
      for (const { v, footer } of footers) if (v.command.includes(scratch) && !footer?.script) problems.push(`validation "${v.command}" runs a script under ${scratch}, which \`gc\` deletes at close: run it as \`goal.mjs run --script <file> -- <command>\` so the log keeps its text`);
    }
  }
  return { ok: problems.length === 0, conclusion: byWaiver ? 'completed' : r.conclusion ?? null, waived: [...waived], problems };
}

// ------------------------------------------------------ validation logs

const RUN_FOOTER = 'goal.mjs run: ';
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const logsDir = (cwd) => path.join(git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']), 'goal-logs');

/**
 * Run one validation command through the shell in `cwd` and keep its output under the repo's git-common-dir (outside every
 * worktree, so none gets dirty), ending in a footer that records the command, its exit code and the HEAD it ran at.
 * The receipt cites `{ path, sha256 }`; the receipt check re-reads the log, so a validation line is evidence, not prose.
 */
const INTERPRETER = /^(?:sh|bash|zsh|dash|node|python3?|ruby|perl)$/;
/** The file a shell command runs: its first word, or the word right after an interpreter. An option there (`sh -c`,
 *  `sh -s`, `node --eval`, `python3 -m`) runs something else, so the command names no file. Quoted words keep their spaces. */
// ponytail: a command that runs its script later in a pipeline or after `cd … &&` is refused; --script needs the file up front.
function ranFile(command) {
  const words = (command.match(/(?:'[^']*'|"[^"]*"|[^\s'"]+)+/g) ?? []).map((w) => w.replace(/'([^']*)'|"([^"]*)"/g, (_, a, b) => a ?? b));
  const file = INTERPRETER.test(path.basename(words[0] ?? '')) ? words[1] : words[0];
  return file && !file.startsWith('-') ? file : null;
}

export function runLogged(cwd, command, { at = null, mutation = null, script = null } = {}) {
  if (!command.trim()) throw new UsageError('run needs a command after --');
  refuseBlinded(cwd, 'Commit, `goal.mjs worktree return` this worktree, then `worktree get` it again: treehouse slots are then cut under the control plane.');
  const control = controlDir(cwd);
  const registered = hasMarker(control);
  // Checked before the command runs, so a forged line in logs.txt never rides into this run's commit, and no run is wasted.
  if (registered) refuseUncommittedSoleEdits(control, ['logs.txt']);
  const head = git(cwd, ['rev-parse', 'HEAD']);
  const dirty = git(cwd, ['status', '--porcelain']) !== '';
  // --at and --mutation run the command in a throwaway worktree of this repo (an earlier commit of the branch, or HEAD with
  // a patch applied), so the evidence needs no dirty tree and no hand-rolled export; --script keeps the script's text in
  // the log, so a proof script written under tmp/ outlives the cleanup that deletes it. The footer records each.
  const extra = {};
  let preface = '';
  let where = cwd;
  let scratch = null;
  let setup = null;
  if (script !== null) {
    const ran = ranFile(command);
    const scratchRun = at !== null || mutation !== null;
    if (!ran || (scratchRun && !path.isAbsolute(ran)) || path.resolve(cwd, ran) !== path.resolve(script)) throw new UsageError(`--script ${script} is not the file the command runs (${ran ?? 'none'}): the command starts with the file, or with sh, bash, node or python3 and then the file, no option between${scratchRun ? ', by its absolute path, since --at and --mutation run in a scratch tree' : ''}`);
    const text = fs.readFileSync(script, 'utf8');
    extra.script = sha256(text);
    preface += `goal.mjs run --script ${path.basename(script)} (sha256 ${extra.script}):\n${text}\n---\n`;
  }
  if (at !== null || mutation !== null) {
    const rev = commitOf(cwd, at ?? head);
    if (!rev || !ancestorOf(cwd, rev, head)) throw new Refusal(`--at ${at} is no commit of this branch (an ancestor of HEAD ${head.slice(0, 12)})`);
    const patch = mutation === null ? null : fs.readFileSync(mutation, 'utf8');
    if (at !== null) extra.at = rev;
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-run-'));
    where = scratch;
    // Cut and patched inside the try, so the finally removes a half-made scratch tree too.
    setup = () => {
      git(cwd, ['worktree', 'add', '-q', '--detach', scratch, rev]);
      if (patch === null) return;
      const applied = spawnSync('git', ['-C', scratch, 'apply', '--whitespace=nowarn', '-'], { input: patch, encoding: 'utf8' });
      if (applied.status !== 0) throw new Refusal(`--mutation ${mutation} does not apply at ${rev.slice(0, 12)}: ${applied.stderr.trim().split('\n')[0]}`);
      extra.mutation = sha256(patch);
      preface += `goal.mjs run --mutation (sha256 ${extra.mutation}), applied at ${rev}:\n${patch}\n---\n`;
    };
  }
  let run;
  try {
    setup?.();
    run = spawnSync(command, { cwd: where, shell: true, encoding: 'utf8', maxBuffer: 1 << 30 });
  } finally {
    if (scratch) {
      spawnSync('git', ['-C', cwd, 'worktree', 'remove', '--force', scratch]);
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }
  const exit = run.status ?? 1;
  const body = `${preface}${run.stdout ?? ''}${run.stderr ?? ''}${run.error ? `${run.error.message}\n` : ''}\n${RUN_FOOTER}${JSON.stringify({ command, exit, head, dirty, ...extra })}\n`;
  const dir = logsDir(cwd);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${head.slice(0, 12)}-${Date.now()}-${process.pid}.log`);
  fs.writeFileSync(file, body);
  const log = { path: file, sha256: sha256(body) };
  // The control plane's logs.txt lists every log this command wrote, so a hand-made file with a footer is not evidence.
  if (registered) {
    withLock(cwd, 'control', () => {
      const logs = `${committedText(control, 'logs.txt') ?? ''}${logLine(log)}\n`;
      writeAndCommit(cwd, control, `[run-log] ${log.sha256.slice(0, 12)} ${command.replace(/\s+/g, ' ').slice(0, 60)}`, { 'logs.txt': logs }, { owner: 'run-log' });
    });
  }
  return { exit, output: `${run.stdout ?? ''}${run.stderr ?? ''}`, log };
}

const logLine = (log) => `${log.sha256}  ${canon(log.path)}`;
/** The footer `goal.mjs run` ended a log with, or null. */
function logFooter(file) {
  try {
    const last = fs.readFileSync(file, 'utf8').trimEnd().split('\n').at(-1);
    return last.startsWith(RUN_FOOTER) ? JSON.parse(last.slice(RUN_FOOTER.length)) : null;
  } catch { return null; }
}

/** A completed receipt's validation line stands only on its log: unchanged, from this repo, same command and exit, at the receipt head, clean. */
function runLogProblems(worktree, v, head) {
  const what = `validation "${v?.command}"`;
  if (typeof v?.log?.path !== 'string' || typeof v?.log?.sha256 !== 'string') return [`${what} has no log; run it as \`goal.mjs run -- ${v?.command}\` and cite the { path, sha256 } it prints`];
  const file = canon(v.log.path);
  const inside = path.relative(canon(logsDir(worktree)), file);
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return [`${what} cites ${v.log.path}, which is not a goal.mjs run log of this repository`];
  if (!fs.existsSync(file)) return [`${what} cites a log that does not exist: ${v.log.path}`];
  if (!/^[0-9a-f]{64}$/.test(v.log.sha256)) return [`${what} log sha256 is not a sha256; copy it from the \`log:\` line \`goal.mjs run\` printed first and last, or run the command again`];
  const body = fs.readFileSync(file, 'utf8');
  if (sha256(body) !== v.log.sha256) return [`${what} log ${v.log.path} does not match its sha256; it changed after the run`];
  const control = controlDir(worktree);
  if (hasMarker(control) && !(committedText(control, 'logs.txt') ?? '').split('\n').includes(logLine(v.log))) {
    return [`${what} log ${v.log.path} is not one \`goal.mjs run\` recorded in the control plane's logs.txt; run the command through \`goal.mjs run -- ${v.command}\` and cite the log it prints`];
  }
  let footer = null;
  try { footer = JSON.parse(body.trimEnd().split('\n').at(-1).slice(RUN_FOOTER.length)); } catch { /* reported below */ }
  if (!footer || !body.trimEnd().split('\n').at(-1).startsWith(RUN_FOOTER)) return [`${what} log ${v.log.path} has no goal.mjs run footer`];
  const problems = [];
  if (footer.command !== v.command) problems.push(`${what} log ran "${footer.command}"`);
  if (footer.exit !== v.exit) problems.push(`${what} claims exit ${v.exit} but its log ended ${footer.exit}`);
  if (footer.head !== head) problems.push(`${what} ran at ${String(footer.head).slice(0, 12)}, not the receipt head ${head.slice(0, 12)}`);
  if (footer.dirty) problems.push(`${what} ran on a dirty worktree, so it proves no commit`);
  return problems;
}

// --------------------------------------------------------------- locks

// Locks this process (or the with-lock that spawned it) already holds; taking one again is a
// no-op, so `with-lock control -- goal.mjs commit …` cannot deadlock on itself.
const held = new Set((process.env.GOAL_LOCKS_HELD ?? '').split(',').filter(Boolean));

export function withLock(repo, name, fn) {
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(name)) throw new Error(`bad lock name: ${name}`); // no dots: .new-* and .break are reserved
  if (held.has(name)) return fn();
  const dir = controlDir(repo);
  const locks = path.join(dir, 'locks');
  const created = fs.mkdirSync(locks, { recursive: true });
  const lock = path.join(locks, name);
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    if (tryAcquire(lock)) break;
    if (stalePidOf(lock) !== null) {
      breakStale(lock);
      continue;
    }
    if (Date.now() > deadline) throw new Error(`lock ${name} still held after ${LOCK_WAIT_MS / 1000}s (${lock})`);
    sleep(100);
  }
  held.add(name);
  try {
    return fn();
  } finally {
    held.delete(name);
    fs.rmSync(lock, { recursive: true, force: true });
    // A lock taken for a repo with no control plane (a command that then refused) must not leave an empty state folder.
    if (created && !hasMarker(dir)) {
      // Only folders this call created (created is d or above it); rmdir fails on one someone else is using.
      for (const d of [locks, dir]) {
        if (path.relative(created, d).startsWith('..')) break;
        try { fs.rmdirSync(d); } catch { break; }
      }
    }
  }
}

/** The dead holder's pid when the lock is stale (older than 10 minutes, holder gone), else null. */
function stalePidOf(lock) {
  let stat;
  try {
    stat = fs.statSync(lock);
  } catch {
    return null;
  }
  if (Date.now() - stat.mtimeMs < STALE_LOCK_MS) return null;
  let pid;
  try {
    pid = Number(fs.readFileSync(path.join(lock, 'pid'), 'utf8'));
  } catch {
    return -1; // no pid file: left by an older goal.mjs that wrote it after mkdir
  }
  try {
    process.kill(pid, 0);
    return null;
  } catch (error) {
    return error.code === 'ESRCH' ? pid : null;
  }
}

// The lock directory appears with its pid already inside (built aside, then renamed into
// place), so no lock is ever observed half-made.
function tryAcquire(lock) {
  const draft = `${lock}.new-${process.pid}-${Date.now()}`;
  fs.mkdirSync(draft);
  fs.writeFileSync(path.join(draft, 'pid'), String(process.pid));
  try {
    fs.renameSync(draft, lock);
    return true;
  } catch (error) {
    fs.rmSync(draft, { recursive: true, force: true });
    if (['EEXIST', 'ENOTEMPTY', 'ENOTDIR', 'EISDIR'].includes(error.code)) return false;
    throw error;
  }
}

// Breaks are serialized by a guard directory, and the lock is re-judged stale while the guard
// is held: a breaker that judged an old lock stale never removes a lock someone re-took since,
// because only a guard holder removes one and a fresh lock is never stale.
// A guard outlives its holder only if that holder dies inside the millisecond break window;
// it is cleared after GUARD_STALE_MS.
export function breakStale(lock) {
  const guard = `${lock}.break`;
  try {
    fs.mkdirSync(guard);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    try {
      if (Date.now() - fs.statSync(guard).mtimeMs > GUARD_STALE_MS) fs.rmdirSync(guard);
    } catch { /* another breaker cleared it */ }
    return;
  }
  try {
    if (stalePidOf(lock) !== null) fs.rmSync(lock, { recursive: true, force: true });
  } finally {
    fs.rmdirSync(guard);
  }
}

// Each ticket header field has one writer. A field outside the committing owner's set must come through unchanged.
const OWNERS = { status: ['status', 'replanned'], claim: ['claims', 'amended'], waive: ['waived'] };
const WRITERS = { status: 'goal.mjs take/status', replanned: 'goal.mjs take/status', claims: 'goal.mjs claim', amended: 'goal.mjs claim', waived: 'goal.mjs waive', fromReview: 'nobody after the ticket is created' };
const ownedFields = (text) => ({
  status: text.match(STATUS_LINE)?.[0] ?? '',
  claims: text.match(CLAIMS_LINE)?.[0] ?? '',
  amended: text.split('\n').filter((l) => l.startsWith('**Claims amended:** ')).join('\n'),
  waived: text.split('\n').filter((l) => l.startsWith('**Waived:** ')).join('\n'),
  replanned: text.split('\n').filter((l) => l.startsWith('**Re-planned:** ')).join('\n'),
  fromReview: text.match(FROM_REVIEW_LINE)?.[0] ?? '',
});

/**
 * A tracker ticket changes only through its fields' owners: a new ticket enters well-formed as blocked or ready-for-agent,
 * Status moves only through `status`, amended claims and waivers only through `claim` and `waive`, the Claims line is edited
 * by hand only before dispatch, and a dispatched ticket (in-flight, needs-human, done) never changes a criterion.
 */
function ticketGuard(control, rel, owner) {
  const file = path.join(control, rel);
  if (!/^tracker\/[^/]+\/issues\/[^/]+\.md$/.test(rel) || !fs.existsSync(file)) return;
  const name = path.basename(rel);
  const after = fs.readFileSync(file, 'utf8');
  const parsed = parseTicket(after);
  if (parsed.problems.length) throw new Refusal(`${name} is malformed: ${parsed.problems.join('; ')}`);
  const committed = committedText(control, rel);
  if (committed === null) {
    if (!['blocked', 'ready-for-agent'].includes(parsed.status)) throw new Refusal(`${name} is new, so it starts blocked or ready-for-agent; \`goal.mjs take\` dispatches it`);
    const { amended, waived, replanned } = ownedFields(after);
    if (amended || waived || replanned) throw new Refusal(`${name} is new; **Claims amended:**, **Waived:** and **Re-planned:** lines are written only by goal.mjs claim, waive and take/status`);
    return;
  }
  const was = parseTicket(committed);
  const allowed = new Set(OWNERS[owner] ?? []);
  if (!FROZEN.has(was.status)) allowed.add('claims');
  const before = ownedFields(committed);
  const now = ownedFields(after);
  for (const field of Object.keys(now)) {
    if (now[field] !== before[field] && !allowed.has(field)) throw new Refusal(`${name}: ${field === 'fromReview' ? '**From review:**' : field} is written only by ${WRITERS[field]}${field === 'claims' ? ' once the ticket is dispatched' : ''}`);
  }
  if (FROZEN.has(was.status) && JSON.stringify(ticketCriteria(committed)) !== JSON.stringify(ticketCriteria(after))) {
    throw new Refusal(`${name} is ${was.status}, so its criteria are frozen; put new work in a new ticket or NOW leads:, and waive a criterion proven wrong with \`goal.mjs waive\``);
  }
}

// Files with one writer: any other commit of a change to them is refused, whatever owner it names or path spelling it uses.
const SOLE_WRITERS = [
  [/^runs\.json$/, 'registry', 'goal.mjs init, tick, stop, resume, adopt, pin and registry dry-run'],
  [/^runs\/[^/]+\/final-verdict\.json$/, 'verdict', '`goal.mjs verdict <slug>` (CLOSE.md step 8)'],
  [/^logs\.txt$/, 'run-log', '`goal.mjs run -- <command>`'],
];

/**
 * Where a run stands lives in three copies (runs.json status, todo.md stage ticks, NOW's `- stage:` line) with one writer:
 * `tick`, plus `setRegistry` for stop, resume and dry-run. Any other commit that changes a copy is refused, so a hand edit
 * cannot ride in under goal.mjs commit or an event. NOW's stage line may also be set by hand to the stage todo.md says is
 * next, which is how a NOW that ran ahead is put back. A raw `git commit` meets it through the pre-commit hook; one that
 * skips the hook (`TO_AUTO_WRITER`, --no-verify) is caught afterwards by `check` while the run is active.
 */
function stageGuard(control, rel, owner) {
  const file = path.join(control, rel);
  const sole = SOLE_WRITERS.find(([pattern]) => pattern.test(rel));
  // A deletion is a change too: a removed runs.json or logs.txt would otherwise commit past its writer.
  if (sole && owner !== sole[1] && committedText(control, rel) !== (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null)) throw new Refusal(`${rel} is written only by ${sole[2]}`);
  if (owner === 'registry' || sole) return;
  const committed = committedText(control, rel);
  if (committed === null || !fs.existsSync(file)) return;
  const after = fs.readFileSync(file, 'utf8');
  const m = rel.match(/^runs\/([^/]+)\/(todo|ledger)\.md$/);
  if (!m) return;
  const [, slug, kind] = m;
  if (kind === 'todo') {
    const was = parseTodo(committed);
    const changed = [...parseTodo(after)].find(([id, ticked]) => (was.has(id) ? was.get(id) !== ticked : ticked));
    if (changed) throw new Refusal(`runs/${slug}/todo.md: stage ${changed[0]} is ticked only by \`goal.mjs tick ${slug} ${changed[0]}\``);
    return;
  }
  const budgets = (text) => (text.split(/^## /m).find((part) => part.startsWith('NOW')) ?? '').match(/^- budgets:.*$/m)?.[0] ?? '';
  if (budgets(after) !== budgets(committed) && /\bused\b/i.test(budgets(after))) throw new Refusal(`runs/${slug}/ledger.md: NOW's budgets: line holds limits only; \`goal.mjs next ${slug}\` prints what is used (\`budget\`), computed from the run's clock and its helper records`);
  const stage = nowStage(after);
  if (stage === nowStage(committed)) return;
  const todo = path.join(control, 'runs', slug, 'todo.md');
  const ticked = fs.existsSync(todo) ? parseTodo(fs.readFileSync(todo, 'utf8')) : new Map();
  const next = STAGES.find((s) => !ticked.get(s.id))?.id ?? 'done';
  if (stage !== next) throw new Refusal(`runs/${slug}/ledger.md: NOW's stage line is written by \`goal.mjs tick\`; by hand it may only name ${next}, the first unticked stage`);
}

/**
 * Refuses when the stage copies `files` name hold an uncommitted hand edit. The writers commit what they read, so without
 * this a hand tick or a hand-edited status would ride into their commit as if they had made it.
 */
function refuseUncommittedStageEdits(control, files) {
  for (const rel of files) {
    try {
      stageGuard(control, rel, null);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      throw new Refusal(`${error.message}; that edit is uncommitted, so undo it (\`git -C ${control} checkout -- ${rel}\`) and use goal.mjs for the change`);
    }
  }
}

/** Refuses when a sole-writer file among `files` differs from HEAD in the working tree (edited, or deleted) before its writer writes it. */
function refuseUncommittedSoleEdits(control, files) {
  for (const rel of files) {
    const sole = SOLE_WRITERS.find(([pattern]) => pattern.test(rel));
    const file = path.join(control, rel);
    if (sole && committedText(control, rel) !== (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null)) {
      throw new Refusal(`${rel} has an uncommitted edit, and it is written only by ${sole[2]}: undo it (\`git -C ${control} checkout -- ${rel}\`) and use goal.mjs for the change`);
    }
  }
}

/**
 * Write control-plane files (null deletes one) and commit them as one step, under the control lock so no other writer
 * interleaves: when the commit fails, every file and the index go back to their state before. Once the commit exists
 * (HEAD moved), nothing is rolled back, because the files are then exactly what HEAD holds.
 */
function writeAndCommit(repo, control, message, writes, opts) {
  return withLock(repo, 'control', () => {
    // A sole-writer file's writer builds on what HEAD holds; an uncommitted hand edit underneath would ride into its commit.
    refuseUncommittedSoleEdits(control, Object.keys(writes));
    const headBefore = spawnSync('git', ['-C', control, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
    const before = Object.keys(writes).map((rel) => [rel, fs.existsSync(path.join(control, rel)) ? fs.readFileSync(path.join(control, rel), 'utf8') : null]);
    try {
      for (const [rel, text] of Object.entries(writes)) {
        if (text === null) fs.rmSync(path.join(control, rel), { force: true });
        else fs.writeFileSync(path.join(control, rel), text);
      }
      // A deleted file git never tracked has nothing to commit (git add would refuse its path); its removal is done.
      const files = Object.keys(writes).filter((rel) => writes[rel] !== null || spawnSync('git', ['-C', control, 'ls-files', '--error-unmatch', '--', rel]).status === 0);
      return files.length ? commit(repo, message, files, opts) : 'nothing to commit';
    } catch (error) {
      // Our commit exists only if it sits right on headBefore with our subject; a raw commit that moved HEAD is not ours.
      const top = spawnSync('git', ['-C', control, 'log', '-1', '--format=%P%n%s'], { encoding: 'utf8' }).stdout.split('\n');
      if (top[0] === headBefore && top[1] === message.split('\n')[0]) throw error;
      for (const [rel, text] of before) {
        if (text === null) fs.rmSync(path.join(control, rel), { force: true });
        else fs.writeFileSync(path.join(control, rel), text);
      }
      spawnSync('git', ['-C', control, 'reset', '-q', '--', ...Object.keys(writes)]);
      throw error;
    }
  });
}

/**
 * Run `fn`, which edits these control files and commits them. A throw puts each file back: `commit` resets only the index
 * when a guard refuses, and the edit left behind made every later call refuse the ticket as uncommitted.
 */
function restoringOnThrow(files, fn) {
  const before = files.map((f) => [f, fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null]);
  try {
    return fn();
  } catch (error) {
    for (const [f, text] of before) {
      if (text === null) fs.rmSync(f, { force: true });
      else fs.writeFileSync(f, text);
    }
    throw error;
  }
}

export function commit(repo, message, files, { owner = null } = {}) {
  if (!files.length) throw new Error('commit needs at least one file');
  const control = requireControl(repo);
  // Paths are relative to the control worktree; a path that resolves inside it from cwd also works,
  // unless only the control-relative reading names a file (commit run from inside runs/<slug>/).
  files = files.map((f) => {
    const fromCwd = path.relative(control, path.resolve(f));
    const inside = fromCwd && !fromCwd.startsWith('..') && !path.isAbsolute(fromCwd);
    if (!inside) return f;
    if (fromCwd !== f && !fs.existsSync(path.resolve(f)) && fs.existsSync(path.join(control, f))) return f;
    return fromCwd;
  });
  return withLock(repo, 'control', () => {
    // A path whose deletion is already staged is in neither the folder nor the index, and `git add` refuses the whole call for it.
    const known = (f, args) => spawnSync('git', ['-C', control, ...args, f], { encoding: 'utf8' }).stdout.trim() !== '';
    const here = files.filter((f) => fs.existsSync(path.join(control, f)) || known(f, ['ls-files', '--cached', '--others', '--exclude-standard', '--']));
    const gone = files.filter((f) => !here.includes(f) && !known(f, ['ls-tree', '-r', '--name-only', 'HEAD', '--']));
    if (gone.length) throw new Refusal(`${gone.join(', ')} is no file in the state folder ${control}, tracked or new; name paths under it`);
    if (here.length) git(control, ['add', '--', ...here]);
    // Guarded as git names what it staged, never as typed: `./runs.json` or a glob pathspec meets the guards `runs.json` does.
    const staged = git(control, ['diff', '--cached', '--name-only', '--no-renames', '--', ...files]).split('\n').filter(Boolean);
    try {
      for (const f of staged) {
        ticketGuard(control, f, owner);
        stageGuard(control, f, owner);
      }
    } catch (error) {
      spawnSync('git', ['-C', control, 'reset', '-q', '--', ...files]);
      throw error;
    }
    if (!staged.length) return 'nothing to commit';
    git(control, ['commit', '-q', '-m', message, '--', ...files], { ...process.env, TO_AUTO_WRITER: '1' });
    return git(control, ['rev-parse', '--short', 'HEAD']);
  });
}

// ------------------------------------------------------------- plumbing

function isLocalPath(value) {
  return value.startsWith('/') || value.startsWith('.') || value.startsWith('file://');
}

function isRemoteOp(args) {
  const cmd = args.find((a) => !a.startsWith('-'));
  if (['push', 'pull', 'ls-remote'].includes(cmd)) return true;
  if (cmd === 'fetch' || cmd === 'clone') {
    const rest = args.slice(args.indexOf(cmd) + 1).filter((a) => !a.startsWith('-'));
    return !rest.length || !isLocalPath(rest[0]);
  }
  return false;
}

/** Refuse push/fetch/pull against a remote when this run was started with --no-remote. A local path is not a remote. */
export function remoteGuard(args) {
  if (!runtime.noRemote || !isRemoteOp(args)) return;
  throw new Refusal(`--no-remote forbids git ${args.find((a) => !a.startsWith('-'))}`);
}

function git(cwd, args, env = process.env) {
  remoteGuard(args);
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env }).trim();
}

export function isLinkedWorktree(repo) {
  const gitDir = fs.realpathSync.native(git(repo, ['rev-parse', '--path-format=absolute', '--git-dir']));
  const common = fs.realpathSync.native(git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']));
  return gitDir !== common;
}

export function commonDirWritable(repo) {
  try {
    fs.accessSync(git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']), fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function canon(p) {
  const resolved = path.resolve(p);
  if (fs.existsSync(resolved)) return fs.realpathSync.native(resolved);
  const parent = path.dirname(resolved);
  if (fs.existsSync(parent)) return path.join(fs.realpathSync.native(parent), path.basename(resolved));
  return resolved;
}

function inside(root, target) {
  const r = canon(root);
  const t = canon(target);
  return t === r || t.startsWith(r + path.sep);
}

export function plannedWrites(repo) {
  const writes = [controlDir(repo)];
  if (isLinkedWorktree(repo) && !commonDirWritable(repo)) writes.push(path.join(controlDir(repo), 'clone'));
  writes.push(path.resolve(repo));
  if (runtime.statusFile) writes.push(path.dirname(path.resolve(runtime.statusFile)));
  return [...new Set(writes)];
}

export function checkAllow(repo) {
  const planned = plannedWrites(repo);
  if (!runtime.allow.length) return { ok: true, planned };
  const outside = planned.filter((p) => !runtime.allow.some((a) => inside(a, p)));
  if (outside.length) throw new Refusal(`refusing to start: writes outside the allow list: ${outside.join(', ')}. Allowed: ${runtime.allow.join(', ')}`);
  return { ok: true, planned };
}

export function preflight(repo) {
  const problems = [];
  try {
    execFileSync('git', ['--version'], { stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    problems.push('git is not on PATH');
  }
  try {
    git(repo, ['rev-parse', '--is-inside-work-tree']);
  } catch {
    problems.push(`${repo} is not a git repository`);
  }
  let state;
  try {
    state = controlDir(repo);
    assertStateOutside(repo, state);
    fs.mkdirSync(path.dirname(state), { recursive: true });
    fs.accessSync(path.dirname(state), fs.constants.W_OK);
  } catch (error) {
    problems.push(error.message.includes('inside the repo') ? error.message : (state ? `state directory is not writable: ${state}` : `state directory cannot be resolved: ${error.message.split('\n')[0]}`));
  }
  if (problems.length) throw new Error(`to-auto cannot start:\n${problems.map((p) => `- ${p}`).join('\n')}`);
  const allow = checkAllow(repo);
  return { ok: true, stateDir: state, linked: isLinkedWorktree(repo), commonDirWritable: commonDirWritable(repo), allow, gitRequirement: 'git on PATH (no minimum version)' };
}

export function prepare(repo) {
  preflight(repo);
  const control = ensureControl(repo);
  const linked = isLinkedWorktree(repo);
  const writable = commonDirWritable(repo);
  const base = git(repo, ['rev-parse', 'HEAD']);
  let workspace = fs.realpathSync.native(repo);
  let cloned = false;
  if (linked && !writable) {
    const dest = path.join(control, 'clone');
    if (!fs.existsSync(path.join(dest, '.git'))) {
      fs.rmSync(dest, { recursive: true, force: true });
      remoteGuard(['clone', fs.realpathSync.native(repo), dest]);
      execFileSync('git', ['clone', '--no-local', '--quiet', fs.realpathSync.native(repo), dest], { stdio: ['ignore', 'pipe', 'pipe'] });
      const id = gitIdentity(repo);
      execFileSync('git', ['-C', dest, 'config', 'user.name', id.name], { stdio: 'ignore' });
      execFileSync('git', ['-C', dest, 'config', 'user.email', id.email], { stdio: 'ignore' });
    }
    workspace = dest;
    cloned = true;
  }
  const info = { cloned, workspace, returnTo: fs.realpathSync.native(repo), base, linked, commonDirWritable: writable };
  fs.writeFileSync(path.join(control, 'workspace.json'), `${JSON.stringify(info, null, 2)}\n`);
  commit(repo, '[state] workspace', ['workspace.json']);
  return info;
}

function readJson(file) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
}

export function supervise(repo) {
  const report = preflight(repo);
  const prepared = prepare(repo);
  const saved = {
    base: runtime.base ? git(prepared.workspace, ['rev-parse', runtime.base]) : prepared.base,
    targetBranch: runtime.targetBranch,
    statusFile: runtime.statusFile,
    noRemote: runtime.noRemote,
    workerModel: runtime.workerModel ?? null,
  };
  fs.writeFileSync(path.join(controlDir(repo), 'supervisor.json'), `${JSON.stringify(saved, null, 2)}\n`);
  commit(repo, '[state] supervisor', ['supervisor.json']);
  return { ...report, ...prepared, supervisor: saved };
}

export function land(repo, slug = null) {
  const control = requireControl(repo);
  // Checked before runs/<slug>/landed.txt is built from it: `land ../../x` wrote outside runs/.
  if (slug !== null) assertSlug(slug);
  const ws = readJson(path.join(control, 'workspace.json'));
  const saved = readJson(path.join(control, 'supervisor.json'));
  const workspace = ws.workspace || fs.realpathSync.native(repo);
  const base = runtime.base || saved.base || ws.base;
  if (!base) throw new Error('land needs a base; pass --base or run prepare');
  const target = runtime.targetBranch || saved.targetBranch || null;
  const statusFile = runtime.statusFile || saved.statusFile || null;
  const range = git(workspace, ['log', '--reverse', '--format=%H %s', `${base}..HEAD`]);
  const commits = range.split('\n').filter(Boolean).map((line) => {
    const sp = line.indexOf(' ');
    return { sha: line.slice(0, sp), subject: line.slice(sp + 1) };
  });
  const items = commits.map((c) => ({ item: c.subject.match(/\bt\d{2}\b/)?.[0] || slug || 'run', sha: c.sha, subject: c.subject }));
  let returned = commits.at(-1)?.sha ?? null;
  if (ws.cloned && commits.length) {
    const returnTo = ws.returnTo;
    if (!commonDirWritable(returnTo)) {
      returned = path.join(control, 'return.bundle');
      git(workspace, ['bundle', 'create', returned, `${base}..HEAD`]);
    } else {
      let current;
      try {
        current = git(returnTo, ['symbolic-ref', '--short', 'HEAD']);
      } catch {
        throw new Refusal('caller HEAD is detached; land refuses to switch branches');
      }
      if (target && current !== target) throw new Refusal(`caller is on ${current}, not ${target}; land refuses to switch branches`);
      git(returnTo, ['fetch', workspace, 'HEAD']);
      git(returnTo, ['merge', '--ff-only', 'FETCH_HEAD']);
      returned = git(returnTo, ['rev-parse', 'HEAD']);
    }
  } else if (target && commits.length) {
    const current = git(workspace, ['symbolic-ref', '--short', 'HEAD']);
    if (current !== target) throw new Refusal(`caller is on ${current}, not ${target}; land refuses to switch branches`);
  }
  const summary = [`landed ${items.length} commit(s)${target ? ` on ${target}` : ''}`, ...items.map((i) => `${i.item} ${i.sha}`)].join('\n') + '\n';
  if (statusFile) {
    const dest = path.resolve(statusFile);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.appendFileSync(dest, summary);
  }
  if (slug) {
    const rel = path.join('runs', slug, 'landed.txt');
    fs.mkdirSync(path.dirname(path.join(control, rel)), { recursive: true });
    fs.writeFileSync(path.join(control, rel), summary);
    commit(repo, `[${slug}] land`, [rel]);
  }
  return { items, summary, returned };
}

// ------------------------------------------------------------ worktrees

/** The treehouse binary: TO_AUTO_TREEHOUSE when set ('' = none), else `treehouse` on PATH, else null. */
function treehouseBin() {
  if (process.env.TO_AUTO_TREEHOUSE !== undefined) return process.env.TO_AUTO_TREEHOUSE || null;
  for (const dir of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    const bin = path.join(dir, 'treehouse');
    try {
      fs.accessSync(bin, fs.constants.X_OK);
      if (fs.statSync(bin).isFile()) return bin;
    } catch { /* not here */ }
  }
  return null;
}

/** The pool slots treehouse lists for `workspace`'s repository; none without treehouse. */
function treehouseSlots(workspace) {
  const bin = treehouseBin();
  if (!bin) return [];
  const run = spawnSync(bin, ['status', '--json'], { cwd: workspace, encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`treehouse status --json failed (exit ${run.status}): ${(run.stderr || run.error?.message || '').trim()}`);
  try {
    return JSON.parse(run.stdout);
  } catch {
    throw new Error(`treehouse status --json printed no JSON list: ${run.stdout.trim().slice(0, 200)}`);
  }
}

/**
 * Ancestor `.gitignore`/`.ignore` files above `dir` that ignore everything below them. treehouse stamps `*` into its pool
 * root, and gitignore-aware tools (oxlint, anything on the ignore crate) read ancestor ignore files: a lint there scans no
 * files and exits 0, so nothing run in such a worktree is evidence.
 */
export function ignoreAllAncestors(dir) {
  // ponytail: literal lines only. `*`, `**` and `**/*` blind the ignore crate from above a root; `/*` and `name/` do not
  // (verified with rg --no-require-git). Add a glob matcher when a real pattern escapes this.
  const ALL = new Set(['*', '**', '**/*']);
  const hits = [];
  let child;
  try { child = fs.realpathSync.native(dir); } catch { child = path.resolve(dir); }
  for (let parent = path.dirname(child); parent !== child; child = parent, parent = path.dirname(parent)) {
    for (const name of ['.gitignore', '.ignore']) {
      let lines;
      try { lines = fs.readFileSync(path.join(parent, name), 'utf8').split('\n').map((l) => l.trim()); } catch { continue; }
      if (lines.some((l) => ALL.has(l))) hits.push(path.join(parent, name));
    }
  }
  return hits;
}

/** Refuse a directory that ignoreAllAncestors flags; `remedy` says what to do instead. */
function refuseBlinded(dir, remedy) {
  const files = ignoreAllAncestors(dir);
  if (!files.length) return;
  throw new Refusal(`${dir} sits under ${files.join(' and ')}, which ignores everything below it: gitignore-aware linters (oxlint, anything on the ignore crate) scan no files there and exit 0, so nothing run in it is evidence. ${remedy}`);
}

/** Where runs commit: the clone `prepare` made when the shared git dir is read-only, else the repo. */
function workspaceOf(repo, control) {
  const ws = readJson(path.join(control, 'workspace.json')).workspace;
  return ws && fs.existsSync(ws) ? ws : fs.realpathSync.native(repo);
}

/**
 * The run's base: goal/bootstrap while it carries setup the default branch lacks, else --base (or the saved supervisor
 * base), else the default branch head. A goal/bootstrap already merged is history: preferring it cut a run 71 commits
 * behind main. One that does not contain the head is refused, so a run never builds on an outdated base.
 */
function runBase(workspace) {
  const has = (ref) => spawnSync('git', ['-C', workspace, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).status === 0;
  const ancestor = (a, b) => spawnSync('git', ['-C', workspace, 'merge-base', '--is-ancestor', a, b]).status === 0;
  const head = defaultHead(workspace, has);
  if (!has('refs/heads/goal/bootstrap') || ancestor('goal/bootstrap', head)) return head;
  if (!ancestor(head, 'goal/bootstrap')) throw new Refusal(`goal/bootstrap does not contain ${head}; rebase it onto ${head} (BOOTSTRAP.md stage 0b), or delete it if its setup is no longer wanted, then \`worktree get\` again`);
  return 'goal/bootstrap';
}

function defaultHead(workspace, has) {
  return runtime.base ?? trunkHead(workspace, has);
}

/** The repo's own line: origin's default branch, else main or master, else HEAD. */
function trunkHead(workspace, has) {
  if (!runtime.noRemote) {
    const head = spawnSync('git', ['-C', workspace, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], { encoding: 'utf8' });
    if (head.status === 0 && head.stdout.trim()) return head.stdout.trim();
  }
  for (const name of ['main', 'master']) if (has(`refs/heads/${name}`)) return name;
  return 'HEAD';
}

/**
 * `{ parent }` when the commit a run branch was cut from is the head of another run's branch and not yet on the repo's own
 * line: the run is stacked on that run, and its branch merges after that one. A run cut from an unmerged run kept the
 * dependency only in prose.
 */
function stackedOn(control, workspace, slug, commit) {
  const rev = (ref) => spawnSync('git', ['-C', workspace, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { encoding: 'utf8' }).stdout.trim();
  const trunk = trunkHead(workspace, (ref) => rev(ref) !== '');
  if (ancestorOf(workspace, commit, trunk)) return {};
  const parent = readRegistry(control).find((r) => r.slug !== slug && rev(`refs/heads/goal/${r.slug}`) === commit);
  return parent ? { parent: parent.slug } : {};
}

/** The path a branch is checked out at in `workspace`'s worktrees, or null. */
function checkedOutAt(workspace, branch) {
  let wt = null;
  for (const line of git(workspace, ['worktree', 'list', '--porcelain']).split('\n')) {
    if (line.startsWith('worktree ')) wt = line.slice(9);
    if (line === `branch refs/heads/${branch}`) {
      if (fs.existsSync(wt)) return wt;
      // Its folder was deleted by hand: git still lists it (prunable), and the branch cannot be checked out again until it is pruned.
      git(workspace, ['worktree', 'prune']);
      return null;
    }
  }
  return null;
}

/** The workspace's main worktree: the owner's checkout, whose HEAD no worktree command may move. */
function mainWorktree(workspace) {
  return fs.realpathSync.native(git(workspace, ['worktree', 'list', '--porcelain']).split('\n')[0].slice(9));
}

/** The checkouts no worktree command may switch: the main worktree, and the workspace itself when that is a linked worktree. */
function ownerCheckouts(workspace) {
  return [...new Set([mainWorktree(workspace), fs.realpathSync.native(workspace)])];
}

/** `git switch` runs only in a linked worktree that is its own root: never an owner's checkout, never a path git would resolve to an enclosing repo. */
function requireSlot(dir, workspace) {
  const bad = notWorktreeRoot(dir) || (ownerCheckouts(workspace).includes(fs.realpathSync.native(dir)) ? `${dir} is an owner checkout (the main checkout, or the workspace)` : null);
  if (bad) throw new Refusal(`${bad}; worktree commands switch branches only in a pool worktree, never in the repository they were run from`);
}

/**
 * Run an external tool (treehouse) and refuse if it moved an owner checkout's HEAD (its branch, or its commit when detached):
 * `undo(result)` gives back what the tool handed out, the HEAD is switched back, and a switch-back that fails is reported.
 */
function keepRootHead(workspace, fn, undo = () => {}) {
  const roots = ownerCheckouts(workspace);
  const read = (root) => ({
    ref: spawnSync('git', ['-C', root, 'symbolic-ref', '-q', 'HEAD'], { encoding: 'utf8' }).stdout.trim(),
    sha: spawnSync('git', ['-C', root, 'rev-parse', '-q', '--verify', 'HEAD'], { encoding: 'utf8' }).stdout.trim(),
  });
  const before = roots.map(read);
  const result = fn();
  // Attached: only the branch counts (the owner may commit meanwhile). Detached: the commit.
  const moved = roots.map((root, i) => [root, before[i], read(root)]).filter(([, b, now]) => (b.ref ? now.ref !== b.ref : now.ref || now.sha !== b.sha));
  if (!moved.length) return result;
  undo(result);
  const failed = moved.map(([root, b]) => {
    const back = spawnSync('git', ['-C', root, 'switch', '--quiet', ...(b.ref ? [b.ref.replace('refs/heads/', '')] : ['--detach', b.sha])], { encoding: 'utf8' });
    return back.status === 0 ? null : `${root} could not be switched back to ${b.ref || b.sha} (${back.stderr.trim()}): switch it back by hand`;
  }).filter(Boolean);
  throw new Refusal(`treehouse moved HEAD of ${moved.map(([root]) => root).join(', ')}; ${failed.length ? failed.join('; ') : 'it was switched back'}. Worktree commands never change the checkout they run from`);
}

function worktreeKey(id) {
  if (id === undefined || id === null) return { key: 'run', ticket: null };
  const nn = ticketId(String(id));
  if (!nn) throw new UsageError(`ticket number must be digits, got ${id}`);
  return { key: `t${nn}`, ticket: nn };
}

function worktreeRecords(control, slug) {
  if (!fs.existsSync(path.join(control, 'runs', slug))) throw new Error(`no run ${slug}; \`goal.mjs init\` it first`);
  const rel = path.join('runs', slug, 'worktrees.json');
  return { rel, file: path.join(control, rel), records: readJson(path.join(control, rel)) };
}

/**
 * The run's (no id) or a ticket's worktree, created once and recorded in runs/<slug>/worktrees.json.
 * treehouse on PATH leases a pooled worktree (deps and build caches kept); otherwise a plain git worktree under
 * <state>/worktrees. A branch already checked out (supervisor mode's target) is borrowed and never removed.
 */
export function worktreeGet(repo, slug, id) {
  const control = requireControl(repo);
  const { key, ticket } = worktreeKey(id);
  return withLock(repo, 'worktrees', () => {
    const { rel, file, records } = worktreeRecords(control, slug);
    const prior = records[key];
    if (prior?.state === 'active' && fs.existsSync(prior.path)) return prior.path;
    const workspace = workspaceOf(repo, control);
    const runBranch = runBranchOf(control, slug);
    const branch = ticket ? `goal/${slug}-t${ticket}` : runBranch;
    const base = ticket ? runBranch : runBase(workspace);
    if (ticket && spawnSync('git', ['-C', workspace, 'rev-parse', '--verify', '--quiet', `refs/heads/${runBranch}`]).status !== 0) {
      throw new Refusal(`run branch ${runBranch} does not exist yet; \`goal.mjs worktree get ${slug}\` first`);
    }
    const exists = spawnSync('git', ['-C', workspace, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).status === 0;
    const at = exists ? checkedOutAt(workspace, branch) : null;
    let record;
    if (at) {
      refuseBlinded(at, `${branch} is checked out there; check it out somewhere else, or drop --target-branch.`);
      record = { backend: 'borrowed', path: at, branch, base: null };
    } else {
      const bin = treehouseBin();
      let wt;
      if (bin) {
        // New slots are cut under the control plane: the default pool root carries that `*` .gitignore.
        const pool = path.join(control, 'worktrees', 'pool');
        const args = ['get', '--lease', '--no-fetch', '--lease-holder', slug, '--worktree-path', path.join(pool, '{slot}', '{repo}')];
        const leased = (r) => r.stdout?.trim().split('\n').at(-1);
        const run = keepRootHead(workspace, () => spawnSync(bin, args, { cwd: workspace, encoding: 'utf8' }), (r) => {
          if (r.status === 0 && leased(r)) spawnSync(bin, ['return', leased(r)], { cwd: workspace });
        });
        wt = leased(run);
        if (run.status !== 0 || !wt || !path.isAbsolute(wt)) throw new Error(`treehouse ${args.join(' ')} failed (exit ${run.status}): ${(run.stderr || run.error?.message || '').trim()}`);
        try {
          // treehouse re-hands any free slot at its recorded path, so an old slot comes back from under the pool root;
          // on any refusal — including a rogue handback of the main checkout — the lease is handed back, else it is kept forever.
          refuseBlinded(wt, `The slot was returned. \`treehouse destroy --yes ${wt}\` (and every other slot of this repository that \`treehouse status\` lists under that root), so the next lease is cut under ${pool}; or set TO_AUTO_TREEHOUSE= to use plain git worktrees.`);
          requireSlot(wt, workspace);
        } catch (error) {
          spawnSync(bin, ['return', wt], { cwd: workspace });
          throw error;
        }
        git(wt, exists ? ['switch', '--quiet', branch] : ['switch', '--quiet', '-c', branch, base]);
      } else {
        wt = path.join(control, 'worktrees', `goal-${slug}${ticket ? `-t${ticket}` : ''}`);
        refuseBlinded(wt, 'Move the control plane (--state-dir or TO_AUTO_HOME) out from under it.');
        git(workspace, exists ? ['worktree', 'add', wt, branch] : ['worktree', 'add', '-b', branch, wt, base]);
      }
      record = { backend: bin ? 'treehouse' : 'git', path: fs.realpathSync.native(wt), branch, base: exists ? null : git(workspace, ['rev-parse', base]) };
      if (!ticket && !exists) Object.assign(record, { baseRef: base, ...stackedOn(control, workspace, slug, record.base) });
      // Reopening the recorded branch keeps where it was cut, so `next` still sees its base and stacking.
      if (exists && prior?.branch === branch) for (const k of ['base', 'baseRef', 'parent']) record[k] ??= prior[k];
    }
    records[key] = { ...record, state: 'active' };
    fs.writeFileSync(file, `${JSON.stringify(records, null, 2)}\n`);
    commit(repo, `[${slug}] worktree ${key} ${record.backend}`, [rel]);
    return record.path;
  });
}

/**
 * Why a treehouse record's slot is no longer `slug`'s to touch (the pool took it back, or leased it to another run), or
 * null. Every reader of a record's tree (return, the done gate, gc) asks this first.
 */
function lentAway(workspace, record, slug, slots = null) {
  if (record.backend !== 'treehouse') return null;
  const slot = (slots ?? treehouseSlots(workspace)).find((s) => canon(s.path) === canon(record.path));
  if (!slot || (slot.status === 'leased' && slot.lease_holder === slug)) return null;
  return `treehouse lists it ${slot.status === 'leased' ? `leased by ${slot.lease_holder}` : slot.status}`;
}

/** Give a worktree back: treehouse returns it to the pool, git removes it; a dirty worktree is refused, never forced. */
export function worktreeReturn(repo, slug, id) {
  const control = requireControl(repo);
  const { key } = worktreeKey(id);
  return withLock(repo, 'worktrees', () => {
    const { rel, file, records } = worktreeRecords(control, slug);
    const r = records[key];
    if (!r) throw new Error(`${slug} has no ${key} worktree`);
    if (r.state === 'returned') return `already returned ${r.path}`;
    let left = '';
    if (r.backend !== 'borrowed' && fs.existsSync(r.path)) {
      const busy = liveWriter(r.path);
      if (busy) throw new Refusal(`${r.path} has ${busyWith(busy)}: returning it now would kill that command; wait for it, or stop it first`);
      const workspace = workspaceOf(repo, control);
      const lent = lentAway(workspace, r, slug);
      if (lent) {
        left = ` (${lent}; left as it is)`;
      } else {
        const dirty = git(r.path, ['status', '--porcelain']);
        if (dirty) throw new Refusal(`${r.path} has uncommitted changes; commit them on ${r.branch} first:\n${dirty}`);
        if (r.backend === 'treehouse') {
          // Detach first: a pool slot that still holds the branch would block the next checkout of it anywhere else.
          requireSlot(r.path, workspace);
          git(r.path, ['switch', '--quiet', '--detach']);
          const run = keepRootHead(workspace, () => spawnSync(treehouseBin() ?? 'treehouse', ['return', r.path], { encoding: 'utf8' }));
          if (run.status !== 0) {
            // The record stays active, so the slot goes back on its branch: left detached, the next commit there is on no branch.
            if (fs.existsSync(r.path)) git(r.path, ['switch', '--quiet', r.branch]);
            throw new Error(`treehouse return ${r.path} failed (exit ${run.status}): ${(run.stderr || run.error?.message || '').trim()}`);
          }
        } else {
          git(workspace, ['worktree', 'remove', r.path]);
        }
      }
    }
    records[key] = { ...r, state: 'returned' };
    fs.writeFileSync(file, `${JSON.stringify(records, null, 2)}\n`);
    commit(repo, `[${slug}] worktree ${key} returned${left}`, [rel]);
    return `returned ${r.path}${left}`;
  });
}

export function worktreeStatus(repo, slug) {
  return worktreeRecords(requireControl(repo), slug).records;
}

/** What `cleanup` would destroy that is not safe elsewhere: active run/ticket worktrees and clone commits the repo lacks. */
function unsafeToClean(repo, dir) {
  const items = [];
  const runs = path.join(dir, 'runs');
  for (const slug of fs.existsSync(runs) ? fs.readdirSync(runs) : []) {
    for (const [key, r] of Object.entries(readJson(path.join(runs, slug, 'worktrees.json')))) {
      if (r.state === 'active') items.push(`${slug} ${key} worktree ${r.path} is active; \`goal.mjs worktree return ${slug}${key === 'run' ? '' : ` ${key.slice(1)}`}\` first`);
    }
  }
  const clone = path.join(dir, 'clone');
  if (fs.existsSync(path.join(clone, '.git'))) {
    for (const line of git(clone, ['for-each-ref', '--format=%(objectname) %(refname:short)', 'refs/heads']).split('\n').filter(Boolean)) {
      const [sha, branch] = line.split(' ');
      if (spawnSync('git', ['-C', repo, 'cat-file', '-e', `${sha}^{commit}`]).status !== 0) items.push(`clone branch ${branch} at ${sha.slice(0, 12)} is not in ${repo}; \`goal.mjs land\` it first`);
    }
  }
  return items;
}

export function cleanup(repo) {
  const dir = controlDir(repo);
  assertStateOutside(repo, dir);
  if (!fs.existsSync(dir)) return `absent ${path.resolve(dir)}`;
  const unsafe = unsafeToClean(repo, dir);
  if (unsafe.length) throw new Refusal(`cleanup would destroy work:\n${unsafe.map((i) => `- ${i}`).join('\n')}`);
  const resolved = fs.realpathSync.native(dir);
  let list = '';
  try {
    list = git(repo, ['worktree', 'list', '--porcelain']);
  } catch { /* the user repo may not be listable */ }
  for (const wt of [...list.matchAll(/^worktree (.*)$/gm)].map((m) => m[1]).slice(1)) {
    const real = canon(wt);
    if (real === resolved || real.startsWith(resolved + path.sep)) git(repo, ['worktree', 'remove', wt]);
  }
  removeTree(resolved);
  return `removed ${resolved}`;
}

/** Why removing worktree `wt` would lose work, or null: it must be its own root, clean, with HEAD on a local branch. */
function heldWork(wt) {
  const bad = notWorktreeRoot(wt);
  if (bad) return bad;
  if (git(wt, ['status', '--porcelain'])) return 'it has uncommitted changes';
  const head = git(wt, ['rev-parse', 'HEAD']);
  if (!git(wt, ['for-each-ref', '--count=1', '--contains', head, '--format=%(refname)', 'refs/heads'])) return `its HEAD ${head.slice(0, 12)} is on no local branch`;
  return null;
}

/** Delete a tree that may hold read-only directories (a packaged venv ships `dr-x------`): unlinking needs write on the parent. */
function removeTree(dir) {
  // Only real directories: chmod follows a symlink, so a linked dir is left to rmSync, which unlinks the link alone.
  const open = (d) => {
    const st = fs.lstatSync(d);
    if (!st.isDirectory()) return;
    fs.chmodSync(d, (st.mode & 0o7777) | 0o700);
    for (const e of fs.readdirSync(d, { withFileTypes: true })) if (e.isDirectory()) open(path.join(d, e.name));
  };
  open(dir);
  fs.rmSync(dir, { recursive: true, force: true });
}

const sizeKB = (p) => Number(spawnSync('du', ['-sk', p], { encoding: 'utf8' }).stdout.split('\t')[0]) || 0;

/**
 * Disk the finished runs (done, stopped, dry-run, and stale: no goal.mjs commit for `staleHours`) of this repo's control plane no longer need: their active worktrees
 * (worktreeReturn), the free pool slots under <state>/worktrees/pool (treehouse destroy), git worktrees under
 * <state>/worktrees that no record names, and <state>/tmp/<slug> of a run that cannot resume (not stopped). A worktree goes
 * only when that loses nothing: clean, with its HEAD on a local branch, which keeps every commit. logs/ and the
 * repository's goal-logs stay, since receipts cite them. Report-only unless `apply`; each removal is logged to gc.log.
 */
export function gc(repo, { apply = false, slots: destroySlots = false, staleHours = STALE_GC_HOURS, now = Date.now() } = {}) {
  const control = requireControl(repo);
  // A plane made before gc.log was ignored gets the line once, committed, so its log never shows as untracked state.
  const ignore = path.join(control, '.gitignore');
  const ignored = fs.existsSync(ignore) ? fs.readFileSync(ignore, 'utf8') : '';
  if (apply && !ignored.split('\n').includes('gc.log')) {
    fs.writeFileSync(ignore, `${ignored}${ignored && !ignored.endsWith('\n') ? '\n' : ''}gc.log\n`);
    commit(repo, '[state] ignore gc.log', ['.gitignore']);
  }
  const workspace = workspaceOf(repo, control);
  // A run no goal.mjs commit has moved for staleHours gives its clean worktrees back too (heldWork keeps any holding work);
  // its branches keep every commit, and `worktree get` cuts the worktree again if it resumes. Sizing takes minutes, so every
  // removal re-reads the registry under its lock: a run registered, resumed or moved since keeps what it records.
  const finishedNow = () => {
    const runs = readRegistry(control);
    const done = new Map(runs.filter((r) => FINISHED_RUNS.has(r.status)).map((r) => [r.slug, r.status]));
    for (const r of runs) {
      if (done.has(r.slug)) continue;
      let age = 0;
      try { age = runAge(control, r, now); } catch { /* age unknown: never treated as stale, `check` reports it */ }
      if (age > staleHours * 3600) done.set(r.slug, 'stale');
    }
    return done;
  };
  const finished = finishedNow();
  const stillFinished = (slug) => {
    if (!finishedNow().has(slug)) throw new Error(`${slug} is running again`);
  };
  const items = [];
  // One item that cannot go is reported and the sweep goes on; nothing is logged as removed unless it was.
  const act = (item, remove) => {
    if (apply && item.action !== 'keep') {
      try {
        remove();
        logGc(control, `${new Date().toISOString()} ${item.action} ${item.path} ${item.kb}KB`);
      } catch (error) {
        Object.assign(item, { action: 'keep', why: error.message.split('\n')[0] });
      }
    }
    items.push(item);
  };
  // Sizing a pool takes minutes, so the worktrees lock (which a running run's `worktree get` waits on) is held only around
  // each removal, which re-reads what it removes first.
  const broken = [];
  const records = (slug) => {
    try {
      return Object.entries(readJson(path.join(control, 'runs', slug, 'worktrees.json')));
    } catch (error) {
      if (!broken.includes(slug)) broken.push(slug);
      return [];
    }
  };
  const claimed = (which) => new Set(readRegistry(control).filter((r) => which(r.slug)).flatMap((r) => records(r.slug)).filter(([, r]) => r.state === 'active').map(([, r]) => canon(r.path)));
  const running = () => {
    const done = finishedNow();
    return claimed((slug) => !done.has(slug));
  };
  let slots = treehouseSlots(workspace);
  /** Why a finished run's active record must stay, or null: the slot is another run's now, or its tree holds work. */
  const recordHeld = (slug, r, slotList) => (r.backend === 'borrowed' || lentAway(workspace, r, slug, slotList) || !fs.existsSync(r.path) ? null : heldWork(r.path));
  for (const [slug] of finished) {
    for (const [key, r] of records(slug)) {
      if (r.state !== 'active') continue;
      const why = recordHeld(slug, r, slots);
      // A treehouse slot's disk is counted where the slot is destroyed, below.
      const kb = !why && r.backend === 'git' && fs.existsSync(r.path) ? sizeKB(r.path) : 0;
      act({ what: 'worktree', run: slug, key, path: r.path, kb, action: why ? 'keep' : 'return', ...(why && { why }) }, () => withLock(repo, 'worktrees', () => {
        stillFinished(slug);
        const held = recordHeld(slug, r, treehouseSlots(workspace));
        if (held) throw new Error(held);
        worktreeReturn(repo, slug, key === 'run' ? undefined : key.slice(1));
      }));
    }
  }
  const pool = path.join(control, 'worktrees', 'pool');
  /** Why `slot` stays, or null; a lease held by a finished run is no claim, a running run's record is. */
  const slotHeld = (slot) => (slot.status === 'leased' && !finishedNow().has(slot.lease_holder) ? `leased by ${slot.lease_holder}`
    : running().has(canon(slot.path)) ? 'a running run records it as its worktree'
      : slot.processes?.length ? 'processes are running in it'
        : heldWork(slot.path));
  if (apply) slots = treehouseSlots(workspace);
  // A free slot keeps its dependencies and build caches for the next run: gc frees a finished run's lease (release) and
  // destroys a slot only with --slots, when the disk matters more than the next run's warm caches.
  const FREE_SLOT = 'a free pool slot, kept for the next run\'s caches (`gc --delete-clean --slots` destroys it)';
  for (const slot of slots.filter((s) => inside(pool, s.path))) {
    const why = slotHeld(slot) ?? (!destroySlots && slot.status !== 'leased' ? FREE_SLOT : null);
    const action = why ? 'keep' : destroySlots ? 'destroy' : 'release';
    act({ what: 'slot', path: slot.path, kb: action === 'destroy' ? sizeKB(slot.path) : 0, action, ...(why && { why }) }, () => withLock(repo, 'worktrees', () => {
      const now = treehouseSlots(workspace).find((s) => canon(s.path) === canon(slot.path));
      const held = now ? slotHeld(now) : 'treehouse no longer lists it';
      if (held) throw new Error(held);
      if (action === 'release') {
        // Detached first, as worktreeReturn does: a free slot that still holds the branch blocks its checkout elsewhere.
        requireSlot(slot.path, workspace);
        git(slot.path, ['switch', '--quiet', '--detach']);
        const back = keepRootHead(workspace, () => spawnSync(treehouseBin(), ['return', slot.path], { cwd: workspace, encoding: 'utf8' }));
        if (back.status !== 0) throw new Error(`treehouse return ${slot.path} failed (exit ${back.status}): ${(back.stderr || back.error?.message || '').trim()}`);
        return;
      }
      // treehouse calls a slot unlanded until the remote default branch has its HEAD; slotHeld has just found it clean
      // with its HEAD on a local branch, so destroying it loses no commit.
      const args = ['destroy', slot.path, '--yes', '--include-unlanded', ...(now.status === 'leased' ? ['--include-leased'] : [])];
      const run = spawnSync(treehouseBin(), args, { cwd: workspace, encoding: 'utf8' });
      if (run.status !== 0 || fs.existsSync(slot.path)) throw new Error(`treehouse ${args.join(' ')} failed (exit ${run.status}): ${(run.stderr || run.stdout || run.error?.message || '').trim()}`);
      const dir = path.dirname(slot.path);
      if (canon(dir) !== canon(pool) && !fs.readdirSync(dir).length) fs.rmdirSync(dir);
    }));
  }
  for (const dir of fs.existsSync(pool) ? fs.readdirSync(pool).map((n) => path.join(pool, n)) : []) {
    for (const p of fs.statSync(dir).isDirectory() ? fs.readdirSync(dir).map((n) => path.join(dir, n)) : []) {
      if (!slots.some((s) => canon(s.path) === canon(p))) items.push({ what: 'orphan', path: p, kb: sizeKB(p), action: 'keep', why: `treehouse does not list it in the pool of ${workspace}; inspect it by hand` });
    }
  }
  const listed = [...git(workspace, ['worktree', 'list', '--porcelain']).matchAll(/^worktree (.*)$/gm)].map((m) => m[1]);
  const named = claimed(() => true);
  for (const wt of listed.filter((p) => fs.existsSync(p) && inside(path.join(control, 'worktrees'), p) && !inside(pool, p) && !named.has(canon(p)))) {
    // BOOTSTRAP's temp worktree (PIPELINE.md § Isolation) is in no record while its stage runs; its stage removes it.
    // A run whose worktrees.json cannot be read names no worktree, so any of these may be its live one.
    const unknown = () => (broken.length ? `${broken.join(', ')}'s worktrees.json is unreadable, so this may be its worktree` : null);
    const why = canon(wt) === canon(path.join(control, 'worktrees', 'bootstrap')) ? 'the bootstrap stage removes it' : unknown() ?? heldWork(wt);
    act({ what: 'unrecorded', path: wt, kb: why ? 0 : sizeKB(wt), action: why ? 'keep' : 'remove', ...(why && { why }) }, () => withLock(repo, 'worktrees', () => {
      if (claimed(() => true).has(canon(wt))) throw new Error('a run has recorded it since');
      const held = unknown() ?? heldWork(wt);
      if (held) throw new Error(held);
      git(workspace, ['worktree', 'remove', wt]);
    }));
  }
  for (const [slug, status] of finished) {
    const dir = path.join(control, 'tmp', slug);
    // readRegistry already refuses a slug that is not one; this keeps the delete inside tmp/ whatever reaches it.
    // (Its parent is compared, not the entry: a tmp/<slug> that is a link is unlinked, never followed.)
    if (!fs.existsSync(dir) || canon(path.dirname(dir)) !== canon(path.join(control, 'tmp')) || path.basename(dir) !== slug) continue;
    const why = status === 'stopped' || status === 'stale' ? `the run is ${status} and may resume` : null;
    act({ what: 'tmp', run: slug, path: dir, kb: why ? 0 : sizeKB(dir), action: why ? 'keep' : 'delete', ...(why && { why }) }, () => {
      if (!['done', 'dry-run'].includes(finishedNow().get(slug))) throw new Error(`${slug} is no longer done`);
      removeTree(dir);
    });
  }
  for (const slug of broken) items.push({ what: 'worktrees.json', run: slug, path: path.join(control, 'runs', slug, 'worktrees.json'), kb: 0, action: 'keep', why: 'unreadable; its worktrees are kept until it is repaired' });
  const kb = items.filter((i) => i.action !== 'keep').reduce((sum, i) => sum + i.kb, 0);
  return { state: control, workspace, [apply ? 'freedKB' : 'reclaimableKB']: kb, items };
}

function logGc(control, line) {
  const file = path.join(control, 'gc.log');
  const lines = [...(fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : []), line].slice(-GC_LOG_LINES);
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
}

/** gc for every control plane in `root` (plus TO_AUTO_HOME when it is one); a plane whose repository is gone is reported. */
export function gcAll(root, opts = {}) {
  const dirs = fs.existsSync(root) ? fs.readdirSync(root).map((d) => path.join(root, d)) : [];
  if (process.env.TO_AUTO_HOME) dirs.push(path.resolve(process.env.TO_AUTO_HOME));
  const saved = runtime.stateDir;
  try {
    return [...new Set(dirs)].filter(hasMarker).sort().map((dir) => {
      const ws = readJson(path.join(dir, 'workspace.json'));
      const repo = ws.returnTo ?? ws.workspace;
      if (!repo) return { state: dir, error: `it has no workspace.json, so its repository is unknown; \`goal.mjs prepare\` from the repository records it, else inspect ${dir} by hand` };
      if (!fs.existsSync(repo)) return { state: dir, error: `its repository ${repo} no longer exists; inspect ${dir} by hand` };
      runtime.stateDir = dir;
      try {
        return gc(repo, opts);
      } catch (error) {
        return { state: dir, error: error.message.split('\n')[0] };
      }
    });
  } finally {
    runtime.stateDir = saved;
  }
}

function checkLine(text) {
  // [ \t], never \s: a prose line ending in `check:` would take the next line as the command.
  const quoted = text.match(/(?:^|\s)check:[ \t]+"([^"]+)"/);
  if (quoted) return quoted[1];
  const line = text.match(/(?:^|\s)check:[ \t]+(\S.*)$/m);
  return line ? line[1].trim() : null;
}

/** Objective `check:` wins, then AGENTS.md / CLAUDE.md, then a Makefile target, then package.json scripts. */
export function discoverCheck(repo, objective = '') {
  const fromObjective = checkLine(objective);
  if (fromObjective) return { command: fromObjective, source: 'objective' };
  for (const name of ['AGENTS.md', 'CLAUDE.md']) {
    const file = path.join(repo, name);
    if (!fs.existsSync(file)) continue;
    const found = checkLine(fs.readFileSync(file, 'utf8'));
    if (found) return { command: found, source: name };
  }
  const makefile = path.join(repo, 'Makefile');
  if (fs.existsSync(makefile)) {
    const text = fs.readFileSync(makefile, 'utf8');
    if (/^check:/m.test(text)) return { command: 'make check', source: 'Makefile' };
    if (/^test:/m.test(text)) return { command: 'make test', source: 'Makefile' };
  }
  const pkgPath = path.join(repo, 'package.json');
  if (fs.existsSync(pkgPath)) {
    const scripts = JSON.parse(fs.readFileSync(pkgPath, 'utf8')).scripts ?? {};
    if (scripts.check) return { command: 'npm run check', source: 'package.json' };
    if (scripts.test) return { command: 'npm test', source: 'package.json' };
  }
  return { command: null, source: null };
}

export function compact(repo, slug) {
  const control = requireControl(repo);
  const ledger = path.join(control, 'runs', slug, 'ledger.md');
  if (!fs.existsSync(ledger)) throw new Error(`${slug} has no ledger`);
  const now = fs.readFileSync(ledger, 'utf8').split(/^## /m).find((s) => s.startsWith('NOW'));
  if (!now || !/^- /m.test(now)) throw new Refusal(`${slug} NOW is empty; rewrite it so it stands alone before compacting`);
  const ahead = stageProblems(control, slug).find((p) => p.code === 'NOW_AHEAD');
  if (ahead) throw new Refusal(`${slug}: ${ahead.message}; set NOW back to the stage the run really reached, or stop the run, before compacting`);
  const drift = todoDrift(control, slug);
  if (drift?.code === 'TODO_AHEAD') throw new Refusal(`${slug}: ${drift.message}, before compacting`);
  const recorded = event(repo, slug, 'compact', 'NOW saved');
  return { ok: true, resume: ledger, event: recorded };
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const TAKES_VALUE = new Set(['--repo', '--state-dir', '--allow', '--base', '--target-branch', '--status-file', '--worker-model']);

const USAGE = `${'usage: goal.mjs [--repo <path>] [--state-dir <path>] [--allow <path>]... [--base <commit>] [--target-branch <name>] [--status-file <path>] [--no-remote] [--worker-model <model>] root | preflight | control | prepare | supervise | land [slug] | cleanup | check-command [--objective <text>] | compact <slug> | helper start <slug> <role> <id> [--brief <file|->] | helper return <slug> <id> [--model <model>] [--final <file|->] | slug <objective> [--new] | init <slug> <objective> --agent <id> --harness <name> [--mode branch|supervisor|pr] [--worker-model <model>] [--no-helpers] | next <slug> | pin <slug> | grant <slug> <path|push:<remote>|pr>... -- <owner words> | check <slug> | check --all [--state-root <dir>] [--stale-hours <n>] [--idle-minutes <n>] | keep-going --agent <id> | worktree get|return <slug> [NN] | worktree status <slug> | gc [--delete-clean [--slots]] [--stale-hours <n>] [--all [--state-root <dir>]] | stop <slug> <reason> | resume <slug> | adopt <slug> --agent <id> --harness <name> | event <slug> <stage> <text> | tick <slug> <stage> [--skipped <reason>] | registry <slug> dry-run | frontier <feature> | take <feature> <n> | status <feature> <id> <status> [--landed <sha>] [-- <reason>] | claims <ticket.md> <path>... | claim <feature> <id> <kind> <path>... -- <why> | waive <feature> <id> <criterion number> [--carried-to <id>] -- <why> | prepare-ticket <feature> <id> | brief <feature> <id> | contract <NN.goal.md> --worktree <wt> --ticket <ticket.md> | merge <feature> <id> [--check <command>] | verdict <slug> | handback <slug> | dispatch <feature> <id> --worktree <wt> -- <orc-dispatch args...> | probe <feature> [id] | run [--at <commit>] [--mutation <patch file>] [--script <file>] -- <command> | receipt <file> --worktree <wt> --base <sha> --ticket <ticket.md> | with-lock <name> -- <cmd...> | commit -m <msg> <file>... | guard-staged'.replace(/ (root \| )/, '\n  root\n  ').split(' | ').join('\n  ')}`;

function main(argv) {
  configure();
  let repo = process.cwd();
  const args = [];
  const allow = [];
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--') { args.push(...argv.slice(i)); break; }
    if (TAKES_VALUE.has(flag)) {
      const value = argv[++i];
      if (!value) throw new UsageError(`${flag} needs a value`);
      if (flag === '--repo') repo = value;
      else if (flag === '--state-dir') runtime.stateDir = value;
      else if (flag === '--allow') allow.push(value);
      else if (flag === '--base') runtime.base = value;
      else if (flag === '--target-branch') runtime.targetBranch = value;
      else if (flag === '--status-file') runtime.statusFile = value;
      else if (flag === '--worker-model') runtime.workerModel = value;
      continue;
    }
    if (flag === '--no-remote') { runtime.noRemote = true; continue; }
    args.push(...argv.slice(i));
    break;
  }
  runtime.allow = allow;
  // `<command> --help` asks for usage; read as an argument it became an objective (`slug --help` printed `help`).
  const own = args.includes('--') ? args.slice(0, args.indexOf('--')) : args;
  if (own.some((a) => a === '--help' || a === '-h')) {
    console.log(USAGE);
    return 0;
  }
  if (args[0] === 'root') {
    console.log(ROOT);
    return 0;
  }
  let saved = null;
  try {
    saved = path.join(stateDir(repo), 'supervisor.json');
  } catch { /* not a git repo yet; preflight reports that */ }
  if (saved && fs.existsSync(saved)) {
    const prior = JSON.parse(fs.readFileSync(saved, 'utf8'));
    if (prior.noRemote) runtime.noRemote = true;
    if (!runtime.base && prior.base) runtime.base = prior.base;
    if (!runtime.targetBranch && prior.targetBranch) Object.assign(runtime, { targetBranch: prior.targetBranch, targetSaved: true });
    if (!runtime.statusFile && prior.statusFile) runtime.statusFile = prior.statusFile;
  }
  const [command, ...rest] = args;
  const print = (value) => console.log(JSON.stringify(value, null, 2));
  if (command === 'root' && rest.length === 0) {
    console.log(ROOT);
    return 0;
  }
  if (command === 'preflight' && rest.length === 0) {
    print(preflight(repo));
    return 0;
  }
  if (command === 'control' && rest.length === 0) {
    preflight(repo);
    console.log(ensureControl(repo));
    return 0;
  }
  if (command === 'prepare' && rest.length === 0) {
    print(prepare(repo));
    return 0;
  }
  if (command === 'supervise' && rest.length === 0) {
    print(supervise(repo));
    return 0;
  }
  if (command === 'land' && rest.length <= 1) {
    print(land(repo, rest[0] ?? null));
    return 0;
  }
  if (command === 'gc') {
    let root = STATE_ROOT;
    let all = false;
    let apply = false;
    let staleHours = STALE_GC_HOURS;
    let slots = false;
    for (let i = 0; i < rest.length; i += 1) {
      if (rest[i] === '--all') all = true;
      else if (rest[i] === '--delete-clean') apply = true;
      else if (rest[i] === '--slots') slots = true;
      else if (rest[i] === '--state-root' && rest[i + 1]) root = rest[++i];
      else if (rest[i] === '--stale-hours' && /^\d+(\.\d+)?$/.test(rest[i + 1] ?? '')) staleHours = Number(rest[++i]);
      else throw new UsageError('gc [--delete-clean [--slots]] [--stale-hours <n>] [--all [--state-root <dir>]]');
    }
    if (!all && rest.includes('--state-root')) throw new UsageError('gc --state-root needs --all');
    print(all ? gcAll(root, { apply, slots, staleHours }) : gc(repo, { apply, slots, staleHours }));
    return 0;
  }
  if (command === 'cleanup' && rest.length === 0) {
    console.log(cleanup(repo));
    return 0;
  }
  if (command === 'check-command' && rest.length <= 2) {
    const objective = rest[0] === '--objective' ? rest[1] : '';
    if (rest[0] && rest[0] !== '--objective') throw new UsageError('check-command takes --objective <text>');
    print(discoverCheck(repo, objective ?? ''));
    return 0;
  }
  if (command === 'compact' && rest.length === 1) {
    print(compact(repo, rest[0]));
    return 0;
  }
  if (command === 'helper' && (rest[0] === 'start' || rest[0] === 'return')) {
    const [verb, slug, ...words] = rest;
    const flags = {};
    const plain = [];
    for (let i = 0; i < words.length; i += 1) {
      const name = { '--model': 'model', '--final': 'final', '--brief': 'brief' }[words[i]];
      if (!name) plain.push(words[i]);
      else if (i + 1 >= words.length) throw new UsageError(`${words[i]} takes a value`);
      else flags[name] = words[i += 1];
    }
    if (verb === 'start' && plain.length === 2 && !('model' in flags) && !('final' in flags)) {
      console.log(helper(repo, slug, 'start', plain[1], { role: plain[0], ...flags }));
      return 0;
    }
    if (verb === 'return' && plain.length === 1 && !('brief' in flags)) {
      console.log(helper(repo, slug, 'return', plain[0], flags));
      return 0;
    }
    throw new UsageError('helper start <slug> <role> <id> [--brief <file|->] | helper return <slug> <id> [--model <model>] [--final <file|->]');
  }
  if (command === 'slug' && (rest.length === 1 || (rest.length === 2 && rest[1] === '--new'))) {
    console.log(slugFor(repo, rest[0], { fresh: rest[1] === '--new' }));
    return 0;
  }
  if (command === 'verdict' && rest.length === 1) {
    print(verdict(repo, rest[0]));
    return 0;
  }
  if (command === 'pin' && rest.length === 1) {
    console.log(pin(repo, rest[0]));
    return 0;
  }
  if (command === 'grant' && rest.indexOf('--') >= 2 && rest.indexOf('--') < rest.length - 1) {
    const cut = rest.indexOf('--');
    console.log(grant(repo, rest[0], rest.slice(1, cut), rest.slice(cut + 1).join(' ')));
    return 0;
  }
  if (command === 'prepare-ticket' && rest.length === 2) {
    print(prepareTicket(repo, rest[0], rest[1]));
    return 0;
  }
  if (command === 'brief' && rest.length === 2) {
    print(brief(repo, rest[0], rest[1]));
    return 0;
  }
  if (command === 'merge' && (rest.length === 2 || (rest.length === 4 && rest[2] === '--check'))) {
    print(mergeTicket(repo, rest[0], rest[1], { check: rest[3] ?? null }));
    return 0;
  }
  if (command === 'stop' && rest.length === 2) {
    console.log(stop(repo, rest[0], rest[1]));
    return 0;
  }
  if (command === 'registry' && rest.length === 2) {
    // BEHAVIOR CHANGE: forward moves belong to `tick`, so the registry cannot run ahead of todo.md and NOW.
    if (RUN_ORDER.includes(rest[1])) throw new Refusal(`the registry moves forward only through \`goal.mjs tick ${rest[0]} <stage>\`: ${rest[1]} follows the tick of stage ${tickingStage(rest[1])}`);
    if (rest[1] === 'stopped') throw new Refusal(`\`goal.mjs stop ${rest[0]} <reason>\` stops a run`);
    console.log(setRegistry(repo, rest[0], rest[1]));
    return 0;
  }
  if (command === 'tick' && (rest.length === 2 || (rest.length === 4 && rest[2] === '--skipped'))) {
    print(tick(repo, rest[0], rest[1], { skipped: rest[3] ?? null }));
    return 0;
  }
  if (command === 'init' && rest.length >= 2) {
    const options = { workerModel: runtime.workerModel };
    for (let i = 2; i < rest.length; i += 1) {
      if (rest[i] === '--no-helpers') { options.noHelpers = true; continue; }
      const names = { '--agent': 'agent', '--harness': 'harness', '--worker-model': 'workerModel', '--mode': 'mode' };
      if (!names[rest[i]] || !rest[i + 1]) throw new UsageError(`init takes --agent <id>, --harness <name>, --mode <${MODES.join('|')}>, --worker-model <model>, and --no-helpers, got ${rest[i]}`);
      options[names[rest[i]]] = rest[++i];
    }
    console.log(init(repo, rest[0], rest[1], options));
    return 0;
  }
  if (command === 'adopt' && rest.length === 5) {
    const options = {};
    for (let i = 1; i < 5; i += 2) {
      const names = { '--agent': 'agent', '--harness': 'harness' };
      if (!names[rest[i]]) throw new UsageError(`adopt takes --agent <id> and --harness <name>, got ${rest[i]}`);
      options[names[rest[i]]] = rest[i + 1];
    }
    console.log(adopt(repo, rest[0], options));
    return 0;
  }
  if (command === 'event' && rest.length === 3) {
    // Skill loads and helper records have their own commands, which check what they record: never a hand-typed line.
    if (['skill', 'helper'].includes(rest[1])) throw new UsageError(`a [${rest[1]}] event comes only from ${rest[1] === 'skill' ? '`matt.mjs resolve <name> --slug <slug>`' : '`goal.mjs helper start|return`'}`);
    console.log(event(repo, rest[0], rest[1], rest[2]));
    return 0;
  }
  if (command === 'claim' && rest.indexOf('--') >= 4) {
    const cut = rest.indexOf('--');
    print(amendClaims(repo, rest[0], rest[1], rest[2], rest.slice(3, cut), rest.slice(cut + 1).join(' ')));
    return 0;
  }
  if (command === 'waive' && rest.includes('--')) {
    const cut = rest.indexOf('--');
    const head = rest.slice(0, cut);
    const carried = head.length === 5 && head[3] === '--carried-to' ? head[4] : null;
    if (head.length !== 3 && carried === null) throw new UsageError('waive <feature> <id> <criterion number> [--carried-to <id>] -- <why>');
    print(waive(repo, head[0], head[1], head[2], rest.slice(cut + 1).join(' '), { carriedTo: carried }));
    return 0;
  }
  if (command === 'handback' && rest.length === 1) {
    print(handback(repo, rest[0]));
    return 0;
  }
  if (command === 'probe' && (rest.length === 1 || rest.length === 2)) {
    const result = probe(repo, rest[0], rest[1] ?? null);
    print(result);
    return result.ok ? 0 : 1;
  }
  if (command === 'run' && rest.includes('--')) {
    const cut = rest.indexOf('--');
    const how = {};
    for (let i = 0; i < cut; i += 2) {
      const name = { '--at': 'at', '--mutation': 'mutation', '--script': 'script' }[rest[i]];
      if (!name || i + 1 >= cut) throw new UsageError('run [--at <commit>] [--mutation <patch file>] [--script <file>] -- <command>');
      how[name] = rest[i + 1];
    }
    rest.splice(0, cut);
    // The first word is the shell command as written (`run -- 'npm test && npm run lint'`). Each later word the shell would
    // read as more than one plain word is quoted back, so `run -- sh -c 'a && b'` runs as typed instead of as `sh -c a && b`.
    const words = rest.slice(1);
    const { exit, output, log } = markedLive(process.cwd(), () => runLogged(process.cwd(), words.map((w, i) => (i === 0 || /^[\w@%+=:,./-]+$/.test(w) ? w : shq(w))).join(' '), how));
    // First and last: a harness that truncates long tool output keeps one end of it, and a receipt cannot cite a log without this line.
    console.log(`log: ${JSON.stringify(log)}`);
    process.stdout.write(output);
    console.log(`log: ${JSON.stringify(log)}`);
    return exit;
  }
  if (command === 'dispatch' && rest.length >= 5 && rest[2] === '--worktree' && rest[4] === '--') {
    return dispatch(repo, rest[0], rest[1], rest[3], rest.slice(5));
  }
  if (command === 'resume' && rest.length === 1) {
    console.log(resume(repo, rest[0]));
    return 0;
  }
  if (command === 'next' && rest.length === 1) {
    const result = next(controlDir(repo), rest[0]);
    print(result);
    return result.stop || result.malformed || result.blocked ? 1 : 0;
  }
  if (command === 'worktree' && ['get', 'return'].includes(rest[0]) && (rest.length === 2 || rest.length === 3)) {
    console.log(rest[0] === 'get' ? worktreeGet(repo, rest[1], rest[2]) : worktreeReturn(repo, rest[1], rest[2]));
    return 0;
  }
  if (command === 'worktree' && rest[0] === 'status' && rest.length === 2) {
    print(worktreeStatus(repo, rest[1]));
    return 0;
  }
  if (command === 'check' && rest.length >= 1) {
    const opts = {};
    let root = STATE_ROOT;
    let all = false;
    let slug = null;
    for (let i = 0; i < rest.length; i += 1) {
      if (rest[i] === '--all') all = true;
      else if (rest[i] === '--state-root' && rest[i + 1]) root = rest[++i];
      else if (rest[i] === '--stale-hours' && /^\d+(\.\d+)?$/.test(rest[i + 1] ?? '')) opts.staleHours = Number(rest[++i]);
      else if (rest[i] === '--idle-minutes' && /^\d+$/.test(rest[i + 1] ?? '')) opts.idleMinutes = Number(rest[++i]);
      else if (!slug && !rest[i].startsWith('-')) slug = rest[i];
      else throw new UsageError('check <slug> | check --all [--state-root <dir>] [--stale-hours <n>] [--idle-minutes <n>]');
    }
    if (all === Boolean(slug)) throw new UsageError('check takes a slug or --all');
    if (all) {
      const lines = checkAll(root, opts);
      if (lines.length) console.log(lines.join('\n'));
      return lines.length ? 1 : 0;
    }
    const result = checkRun(controlDir(repo), slug, opts);
    print(result);
    return result.ok ? 0 : 1;
  }
  if (command === 'keep-going' && rest.length === 2 && rest[0] === '--agent') {
    const root = STATE_ROOT;
    const sessions = process.env.TO_AUTO_SESSIONS || path.join(os.homedir(), '.local', 'state', 'to-auto-sessions');
    print(keepGoing(root, rest[1], sessions));
    return 0;
  }
  if (command === 'frontier' && rest.length === 1) {
    const result = frontier(controlDir(repo), rest[0]);
    print(result);
    return result.malformed.length || result.conflicts.length ? 1 : 0;
  }
  if (command === 'take' && rest.length === 2) {
    if (!/^\d+$/.test(rest[1])) throw new UsageError(`take needs a whole number of free slots, got ${rest[1]}`);
    print(take(repo, rest[0], Number(rest[1])));
    return 0;
  }
  if (command === 'status' && rest.length >= 3) {
    const cut = rest.includes('--') ? rest.indexOf('--') : rest.length;
    const flags = rest.slice(3, cut);
    if (!(flags.length === 0 || (flags.length === 2 && flags[0] === '--landed'))) throw new UsageError('status <feature> <id> <status> [--landed <sha>] [-- <reason>]');
    console.log(setStatus(repo, rest[0], rest[1], rest[2], { landed: flags[1] ?? null, reason: rest.slice(cut + 1).join(' ') }));
    return 0;
  }
  if (command === 'claims' && rest.length >= 1) {
    const result = claimsBreach(fs.readFileSync(rest[0], 'utf8'), rest.slice(1));
    print(result);
    return result.unclaimed.length || result.guarded.length ? 1 : 0;
  }
  if (command === 'receipt' && rest.length === 7) {
    const flags = Object.fromEntries([1, 3, 5].map((i) => [rest[i], rest[i + 1]]));
    if (!flags['--worktree'] || !flags['--base'] || !flags['--ticket']) throw new UsageError('receipt needs --worktree <wt> --base <sha> --ticket <ticket.md>');
    const result = checkReceipt({ text: fs.readFileSync(rest[0], 'utf8'), worktree: flags['--worktree'], base: flags['--base'], ticketText: fs.readFileSync(flags['--ticket'], 'utf8') });
    print(result);
    return result.ok ? 0 : 1;
  }
  if (command === 'contract' && rest.length === 5 && rest[1] === '--worktree' && rest[3] === '--ticket') {
    const result = checkContract({ text: fs.readFileSync(rest[0], 'utf8'), ticketText: fs.readFileSync(rest[4], 'utf8'), worktree: rest[2] });
    result.problems.push(...sinceDispatch(rest[4]));
    result.ok = !result.problems.length;
    print(result);
    return result.ok ? 0 : 1;
  }
  if (command === 'with-lock' && rest.length >= 3 && rest[1] === '--') {
    // Marked from before the wait: a worker queued behind another ticket's suite is still a worker.
    return markedLive(process.cwd(), () => withLock(repo, rest[0], () => {
      const env = { ...process.env, GOAL_LOCKS_HELD: [...held].join(',') };
      const run = spawnSync(rest[2], rest.slice(3), { stdio: 'inherit', env });
      if (run.error) throw run.error;
      return run.status ?? 1;
    }));
  }
  if (command === 'guard-staged' && rest.length === 0) {
    guardStaged(repo);
    return 0;
  }
  if (command === 'commit' && rest[0] === '-m' && rest.length >= 3) {
    let subject = rest[1];
    if (!/^\[[a-z0-9][a-z0-9-]*\] \S/.test(subject)) {
      // Files of one run name their run, so the prefix is written, not demanded: workers typed their own subject on
      // heartbeat after heartbeat and each refusal cost a round trip.
      const slugs = new Set(rest.slice(2).map((f) => f.match(/(?:^|\/)(?:runs|tracker)\/([a-z0-9][a-z0-9-]*)\//)?.[1] ?? ''));
      if (slugs.size !== 1 || slugs.has('') || !subject.trim()) throw new UsageError(`commit subject must start with [<slug>] (e.g. "[${'my-run'}] t01 status"), got "${subject}"`);
      subject = `[${[...slugs][0]}] ${subject.trim()}`;
    }
    console.log(commit(repo, subject, rest.slice(2)));
    return 0;
  }
  // A known command typed wrong gets its own lines: the whole list buried what was wrong with the call.
  const forms = USAGE.split('\n').map((line) => line.trim()).filter((line) => line === command || line.startsWith(`${command} `));
  console.error(forms.length ? forms.map((line) => `usage: goal.mjs ${line}`).join('\n') : USAGE);
  return 2;
}

// Both sides in on-disk spelling: a path typed in another case (macOS) is still this file, and main() still runs.
if (process.argv[1] && fs.realpathSync.native(process.argv[1]) === fs.realpathSync.native(fileURLToPath(import.meta.url))) {
  // exitCode, never process.exit(): exit drops whatever a pipe has not taken yet, so `goal.mjs run -- <suite> | tail`
  // lost the log line and `goal.mjs receipt … | <parser>` read truncated JSON.
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exitCode = error instanceof UsageError ? 2 : error instanceof Refusal ? 1 : 3;
  }
}
