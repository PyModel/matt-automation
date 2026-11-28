import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GUARD = path.join(HERE, 'to-auto-guard.mjs');
const GOAL = path.join(HERE, 'goal.mjs');
const tmp = (prefix) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));

function world() {
  const repo = tmp('guard-repo-');
  for (const args of [['init', '-q', '-b', 'main'], ['config', 'user.email', 't@t'], ['config', 'user.name', 't'], ['commit', '-q', '--allow-empty', '-m', 'init']]) execFileSync('git', ['-C', repo, ...args]);
  const env = { ...process.env, TO_AUTO_HOME: path.join(tmp('guard-state-'), 'state'), TO_AUTO_SESSIONS: tmp('guard-sessions-') };
  const goal = (...args) => {
    const r = spawnSync(process.execPath, [GOAL, '--repo', repo, ...args], { env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  };
  const hook = (input) => {
    const r = spawnSync(process.execPath, [GUARD], { env, input: JSON.stringify({ session_id: 's1', cwd: repo, ...input }), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim() ? (r.stdout.trim().startsWith('{') ? JSON.parse(r.stdout) : r.stdout.trim()) : null;
  };
  const decision = (tool_name, tool_input) => hook({ hook_event_name: 'PreToolUse', tool_name, tool_input })?.hookSpecificOutput?.permissionDecision ?? 'allow';
  const bash = (command) => decision('Bash', { command });
  return { repo, env, goal, hook, decision, bash };
}

const INCIDENT = 'cd /home/u/app && git worktree add -q -b claude/t-705-fix /home/u/wt-705 origin/main && cd /home/u/wt-705 && python3 - <<\'EOF\'\nprint(1)\nEOF';

test('an unmarked session is never touched', () => {
  const w = world();
  assert.equal(w.bash(INCIDENT), 'allow');
  assert.equal(w.bash('gh pr create --fill'), 'allow');
  assert.equal(w.decision('Agent', { prompt: 'x' }), 'allow');
});

test('a /to-auto prompt or the to-auto Skill marks the session and tells it its id', () => {
  const w = world();
  assert.equal(w.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'please fix the build' }), null);
  assert.equal(w.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'a note: once you type /to-auto in a session the guard blocks git worktree add' }), null, 'quoting the command in prose does not invoke it');
  assert.equal(w.bash(INCIDENT), 'allow');
  assert.match(w.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/to-auto complete the master plan' }), /to-auto session s1: pass `--agent s1 --harness claude-code`/);
  assert.equal(w.bash(INCIDENT), 'deny');
  const v = world();
  const out = v.hook({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'to-auto', args: 'x' } });
  assert.match(out.hookSpecificOutput.additionalContext, /--agent s1/);
  assert.equal(v.bash('gh pr create --fill'), 'deny');
  const u = world();
  assert.equal(u.hook({ hook_event_name: 'UserPromptExpansion', command_name: 'deploy', prompt: '/deploy' }), null);
  assert.equal(u.bash('gh pr create --fill'), 'allow');
  u.hook({ hook_event_name: 'UserPromptExpansion', command_name: 'to-auto', command_args: 'x', prompt: '/to-auto x' });
  assert.equal(u.bash('gh pr create --fill'), 'deny');
});

test('marked session with no active run: the incident, PRs, pushes, new branches and helper agents are denied; reading and goal.mjs are not', () => {
  const w = world();
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/to-auto x' });
  for (const command of [INCIDENT, 'git -C /r worktree add ../wt main', 'gh pr create --fill', 'gh pr merge 785 --squash', 'git push -u origin HEAD', 'git -C /r push', 'git --no-pager push', 'sh -c "git push"', 'git switch -c claude/x', 'git checkout -b claude/x', 'git switch --orphan x', 'git branch claude/x', 'git branch -c claude/x', 'git branch --track claude/x origin/main', 'git branch -t claude/x origin/main', 'git branch --no-track claude/x', 'git pus""h origin HEAD', "git pu\\sh", "git 'push'", 'gh issue create -t x', 'gh issue comment 1 -b x', 'gh pr edit 1 --title x', 'gh pr checkout 1', 'gh api repos/o/r/pulls -X POST -f title=x', 'gh api --method=PATCH repos/o/r/pulls/1 -f state=closed', 'gh api repos/o/r/issues -f title=x', 'gh api -X DELETE repos/o/r/issues/comments/1', 'gh api -XPOST repos/o/r/issues', 'gh api repos/o/r/issues -ftitle=x']) assert.equal(w.bash(command), 'deny', command);
  assert.equal(w.decision('Agent', { prompt: 'fix T-393' }), 'deny');
  const reason = w.hook({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: {} }).hookSpecificOutput.permissionDecisionReason;
  assert.match(reason, /goal\.mjs init <slug>/);
  for (const command of ['git status', 'git log --oneline -3 origin/main', 'git stash push -m wip', 'git log --grep=push', 'git commit -m "push later"', 'git branch -a', 'git branch -d claude/x', 'git branch -u origin/main', 'git branch --set-upstream-to=origin/main', 'gh pr view 785 --json state', 'gh pr list', 'gh issue view 1', 'gh api repos/o/r/pulls', 'gh api -X GET repos/o/r/issues -f state=open', 'gh api --method HEAD repos/o/r', 'gh api -XGET repos/o/r/issues -f state=open', 'gh api repos/o/r/issues --jq .[].title', `node ${GOAL} next x`, `node ${GOAL} init x "X"`, `node ${GOAL} worktree get x`]) assert.equal(w.bash(command), 'allow', command);
});

test('an active run allows helpers but never a hand-typed worktree; a stopped run counts as none', () => {
  const w = world();
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: '  /to-auto x' });
  w.goal('control');
  w.goal('init', 'x', 'X', '--agent', 's0', '--harness', 'test');
  assert.equal(w.decision('Agent', { prompt: 'implement ticket 01' }), 'allow');
  assert.equal(w.bash(INCIDENT), 'deny');
  assert.match(w.hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: INCIDENT } }).hookSpecificOutput.permissionDecisionReason, /goal\.mjs worktree get/);
  w.goal('stop', 'x', 'paused');
  assert.equal(w.bash('gh pr create --fill'), 'deny');
  assert.equal(w.decision('Agent', { prompt: 'x' }), 'deny');
});

test('a session cannot spawn a helper for a solo run it adopted without a slash command', () => {
  const w = world();
  w.goal('control');
  w.goal('init', 'x', 'X', '--agent', 'old-session', '--harness', 'test', '--no-helpers');
  assert.equal(w.decision('Agent', { prompt: 'review' }), 'allow', 'a peer run does not restrict this session');
  w.goal('adopt', 'x', '--agent', 's1', '--harness', 'test');
  assert.equal(w.decision('Agent', { prompt: 'review' }), 'deny');
});

test('a marked adopter is released when the older run finishes', () => {
  const w = world();
  w.goal('control');
  w.goal('init', 'x', 'X', '--agent', 'old-session', '--harness', 'test');
  const registry = path.join(w.env.TO_AUTO_HOME, 'runs.json');
  const fixtureUpdate = (fields) => {
    const runs = JSON.parse(fs.readFileSync(registry, 'utf8'));
    Object.assign(runs[0], fields);
    fs.writeFileSync(registry, JSON.stringify(runs));
    execFileSync('git', ['-C', w.env.TO_AUTO_HOME, 'commit', '-qam', '[x] fixture update'], { env: { ...w.env, TO_AUTO_WRITER: '1' } });
  };
  fixtureUpdate({ started: '2020-01-01T00:00:00Z' });
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/to-auto x' });
  w.goal('adopt', 'x', '--agent', 's1', '--harness', 'test');
  assert.equal(w.bash(INCIDENT), 'deny');
  fixtureUpdate({ status: 'done' });
  assert.equal(w.bash(INCIDENT), 'allow');
});

// A run pushed its branch to a forge with no grant, against its own "no push" decision, and nothing denied it.
test('with a run active, a push needs a push:<remote> grant and a PR write a pr grant, both quoted from the owner', () => {
  const w = world();
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/to-auto ship the importer and open a draft PR when it is green' });
  w.goal('control');
  w.goal('init', 'x', 'ship the importer', '--agent', 's1', '--harness', 'test');
  const reason = (command) => w.hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }).hookSpecificOutput.permissionDecisionReason;
  for (const command of ['git push', 'git push -u origin HEAD', 'git -C /r push lab abc:refs/heads/goal/x', 'sh -c "git push"', 'gh pr create --draft --fill', 'gh pr merge 7 --squash', 'glab mr create --fill']) assert.equal(w.bash(command), 'deny', command);
  assert.match(reason('git push lab HEAD'), /push:lab has no grant in run x.*goal\.mjs grant x push:lab -- "<their words>"/);
  for (const command of ['git status', 'git log --grep=push', 'git stash push -m wip', 'gh pr view 7', 'git commit -m "push later"']) assert.equal(w.bash(command), 'allow', command);
  // The mode grants nothing, and neither do words the owner never wrote.
  const refused = spawnSync(process.execPath, [GOAL, '--repo', w.repo, 'grant', 'x', 'push:origin', '--', 'push it wherever you like'], { env: w.env, encoding: 'utf8' });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /is not something the owner wrote/);
  w.goal('grant', 'x', 'pr', '--', 'open a draft PR');
  assert.equal(w.bash('gh pr create --draft --fill'), 'allow');
  assert.equal(w.bash('git push -u origin HEAD'), 'deny', 'a PR grant is not a push grant');
  // An owner message sent mid-run (a side task) is the owner's words too.
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'also push the branch to the lab remote so the runner can test it' });
  w.goal('grant', 'x', 'push:lab', '--', 'push the branch to the lab remote');
  assert.equal(w.bash('git push lab HEAD:refs/heads/goal/x'), 'allow');
  assert.equal(w.bash('git push origin HEAD'), 'deny', 'the grant names one remote');
  assert.deepEqual(fs.readFileSync(path.join(w.env.TO_AUTO_SESSIONS, 's1.effects.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).targets.join()), ['pr', 'push:lab'], 'what the guard let through is on record for the hand-back');
  assert.equal(w.bash('git push lab HEAD && git push origin HEAD'), 'deny', 'every push in the command needs its grant');
});

test('a grant is this session\'s own, names its remote, and never comes from a prohibition or a hand edit', () => {
  const w = world();
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/to-auto ship it. Never push to origin. Push the branch to the lab remote when green, no PR needed. Set up the label component. For the docs job, open a draft PR.' });
  w.goal('control');
  w.goal('init', 'x', 'ship it', '--agent', 's1', '--harness', 'test');
  const grant = (...args) => spawnSync(process.execPath, [GOAL, '--repo', w.repo, 'grant', 'x', ...args], { env: w.env, encoding: 'utf8' });
  for (const quote of ['push to origin', 'Never push to origin']) assert.match(grant('push:origin', '--', quote).stderr, /said not to/, quote);
  assert.match(grant('push:lab', '--', 'Set up the label component').stderr, /do not name push:lab/, '"label" does not name the lab remote');
  // A push grant names where: words for one remote grant no other, and push:* needs words for any remote.
  for (const target of ['push:origin', 'push:*']) assert.match(grant(target, '--', 'Push the branch to the lab remote when green').stderr, new RegExp(`do not name ${target.replace('*', '\\*')}`), target);
  w.goal('grant', 'x', 'push:lab', '--', 'Push the branch to the lab remote when green');
  assert.equal(w.bash('git push lab HEAD'), 'allow');
  // Where a push goes without a named remote is git config the hook cannot see: only push:* covers it.
  for (const command of ['git push', 'git push -u', 'git push --repo=origin', 'git push origin --repo=lab']) assert.equal(w.bash(command), 'deny', command);
  assert.equal(w.bash('git push -o ci.skip lab HEAD'), 'allow', 'an option value is not the remote');
  // git reads `--push-o lab` as `--push-option lab` and `-fo lab` as `-f -o lab`: the remote is origin either way.
  for (const command of ['git push --push-o lab origin HEAD', 'git push --rep lab', 'git push -fo lab origin HEAD', 'git push -ofoo origin lab', 'git push --recurse-submodules check origin', 'git push \\\n  origin HEAD']) assert.equal(w.bash(command), 'deny', command);
  for (const command of ['git push -f lab HEAD', 'git push -folab lab HEAD', 'git push --recurse-submodules=check lab HEAD']) assert.equal(w.bash(command), 'allow', command);
  // Every PR write needs the pr grant, through gh pr or gh api alike; reading does not.
  for (const command of ['gh pr edit 7 --title x', 'gh pr close 7', 'gh api repos/o/r/pulls -X POST -f title=x', 'gh api -X PUT repos/o/r/pulls/1/merge']) assert.equal(w.bash(command), 'deny', command);
  // addComment takes a PR by node id and names no PR: any mutation needs the pr grant.
  for (const command of ['gh api graphql -f query=\'mutation { mergePullRequest(input: {pullRequestId: "x"}) { clientMutationId } }\'', 'gh api graphql -f query=\'mutation { addComment(input: {subjectId: "PR_x", body: "c"}) { clientMutationId } }\'', 'gh api graphql -F query=@q.graphql', 'gh api graphql -f query="$Q"', 'gh api graphql -f query=" $Q"', 'gh api graphql -f query="$(cat q.graphql)"', 'gh api graphql -f query=\'\n  mutation { addComment(input: {subjectId: "PR_x", body: "c"}) { clientMutationId } }\'', 'gh api \\\n  graphql -f query="$Q"', 'gh api \\\n  -X POST repos/o/r/pulls -f title=t']) assert.equal(w.bash(command), 'deny', command);
  for (const command of ['gh pr view 7', 'gh api repos/o/r/pulls/1', 'gh api graphql -f query=\'query { viewer { login } }\'', 'gh api graphql -f query=\'query($n: String!) { user(login: $n) { name } }\' -f n=octocat']) assert.equal(w.bash(command), 'allow', command);
  const effects = fs.readFileSync(path.join(w.env.TO_AUTO_SESSIONS, 's1.effects.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(effects.map((e) => [e.targets.join(), e.runs.join(), e.state]), Array(5).fill(['push:lab', 'x', fs.realpathSync(w.env.TO_AUTO_HOME)]), 'each allowed push is one effect naming its run and control plane');
  // A command whose targets two runs of the session granted is recorded once per target, under the run that granted it.
  w.goal('init', 'y', 'docs job', '--agent', 's1', '--harness', 'test');
  w.goal('grant', 'y', 'pr', '--', 'For the docs job, open a draft PR');
  assert.equal(w.bash('git push lab HEAD && gh pr create --fill'), 'allow');
  const split = fs.readFileSync(path.join(w.env.TO_AUTO_SESSIONS, 's1.effects.jsonl'), 'utf8').trim().split('\n').slice(-2).map((l) => JSON.parse(l));
  assert.deepEqual(split.map((e) => [e.targets.join(), e.runs.join()]), [['push:lab', 'x'], ['pr', 'y']]);
  // A grant typed into runs.json is no owner's words.
  const runs = path.join(w.env.TO_AUTO_HOME, 'runs.json');
  const data = JSON.parse(fs.readFileSync(runs, 'utf8'));
  data[0].grants.push({ paths: ['push:origin'], source: 'owner', quote: 'push to origin whenever', at: new Date().toISOString() });
  fs.writeFileSync(runs, JSON.stringify(data));
  assert.equal(w.bash('git push origin HEAD'), 'deny');
  // Another marked session never borrows this run's grants.
  const s2 = (input) => spawnSync(process.execPath, [GUARD], { env: w.env, input: JSON.stringify({ session_id: 's2', cwd: w.repo, ...input }), encoding: 'utf8' });
  s2({ hook_event_name: 'UserPromptSubmit', prompt: '/to-auto something else' });
  const borrowed = JSON.parse(s2({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git push lab HEAD' } }).stdout).hookSpecificOutput;
  assert.equal(borrowed.permissionDecision, 'deny');
  assert.match(borrowed.permissionDecisionReason, /owns no active run, so push:lab has no grant/);
});

test('a new /to-auto after a finished run starts clean: the old run\'s words and effects grant nothing', () => {
  const w = world();
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/to-auto first job and push to origin when done' });
  w.goal('control');
  w.goal('init', 'a', 'first job', '--agent', 's1', '--harness', 'test');
  w.goal('grant', 'a', 'push:origin', '--', 'push to origin when done');
  assert.equal(w.bash('git push origin HEAD'), 'allow');
  const runs = path.join(w.env.TO_AUTO_HOME, 'runs.json');
  const data = JSON.parse(fs.readFileSync(runs, 'utf8'));
  // Fixed times, not the clock: the mark, then the run, both well before the next invocation.
  fs.writeFileSync(path.join(w.env.TO_AUTO_SESSIONS, 's1'), new Date(Date.now() - 10 * 60_000).toISOString());
  data[0].started = new Date(Date.now() - 5 * 60_000).toISOString();
  data[0].status = 'done';
  fs.writeFileSync(runs, JSON.stringify(data));
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/to-auto second job, local commits only' });
  assert.equal(fs.existsSync(path.join(w.env.TO_AUTO_SESSIONS, 's1.effects.jsonl')), false, 'the finished run\'s effects went with its mark');
  const kept = fs.readFileSync(path.join(w.env.TO_AUTO_SESSIONS, 's1.owner.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).text);
  assert.deepEqual(kept, ['/to-auto second job, local commits only'], 'the next run can quote only what the owner said for it');
  assert.equal(w.bash('git push origin HEAD'), 'deny');
});

test('a new /to-auto after this session\'s run finished starts clean while another session\'s run keeps the mark; an active run keeps its words', () => {
  const w = world();
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/to-auto first job and push to origin when done' });
  w.goal('control');
  w.goal('init', 'a', 'first job', '--agent', 's1', '--harness', 'test');
  w.goal('grant', 'a', 'push:origin', '--', 'push to origin when done');
  w.goal('init', 'b', 'other job', '--agent', 'someone-else', '--harness', 'test');
  assert.equal(w.bash('git push origin HEAD'), 'allow');
  const store = path.join(w.env.TO_AUTO_SESSIONS, 's1.owner.jsonl');
  const kept = () => fs.readFileSync(store, 'utf8').trim().split('\n').map((l) => JSON.parse(l).text);
  // Typed again while its own run is still active, the run keeps the words it was granted by.
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/to-auto keep going' });
  assert.deepEqual(kept(), ['/to-auto first job and push to origin when done', '/to-auto keep going']);
  assert.equal(w.bash('git push origin HEAD'), 'allow');
  const runs = path.join(w.env.TO_AUTO_HOME, 'runs.json');
  const data = JSON.parse(fs.readFileSync(runs, 'utf8'));
  fs.writeFileSync(path.join(w.env.TO_AUTO_SESSIONS, 's1'), new Date(Date.now() - 10 * 60_000).toISOString());
  data[0].started = new Date(Date.now() - 5 * 60_000).toISOString();
  data[0].status = 'done';
  fs.writeFileSync(runs, JSON.stringify(data));
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/to-auto second job, local commits only' });
  assert.deepEqual(kept(), ['/to-auto second job, local commits only'], 'run a\'s words went, though run b keeps the mark');
  assert.equal(fs.existsSync(path.join(w.env.TO_AUTO_SESSIONS, 's1.effects.jsonl')), false);
  assert.equal(fs.existsSync(path.join(w.env.TO_AUTO_SESSIONS, 's1')), true, 'marked again for the new run');
  assert.equal(w.bash(INCIDENT), 'deny');
  // The skill loading for that prompt is a second to-auto event: it keeps the words just typed.
  w.hook({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'to-auto', args: 'second job' } });
  assert.deepEqual(kept(), ['/to-auto second job, local commits only'], 'the new run\'s words stay');
});

test('a later prohibition revokes a grant until the owner asks again, and a negation clauses away still counts', () => {
  const w = world();
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/to-auto ship it and push the branch to the lab remote when green. Do not, under any circumstances whatsoever, push to origin.' });
  w.goal('control');
  w.goal('init', 'x', 'ship it', '--agent', 's1', '--harness', 'test');
  const grant = (...args) => spawnSync(process.execPath, [GOAL, '--repo', w.repo, 'grant', 'x', ...args], { env: w.env, encoding: 'utf8' });
  assert.match(grant('push:origin', '--', 'push to origin').stderr, /said not to/);
  w.goal('grant', 'x', 'push:lab', '--', 'push the branch to the lab remote when green');
  assert.equal(w.bash('git push lab HEAD'), 'allow');
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Wait: no PR, and never push to the lab remote, the CI there is down.' });
  assert.equal(w.bash('git push lab HEAD'), 'deny', 'the owner\'s later word on lab wins');
  assert.match(grant('push:lab', '--', 'push the branch to the lab remote when green').stderr, /after writing .* the owner said not to/);
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'CI is back: push the branch to the lab remote when green' });
  assert.equal(w.bash('git push lab HEAD'), 'allow', 'asked again, the grant stands');
  // A permission with a no elsewhere revokes nothing: a list item, a but, a negation after the action.
  for (const prompt of ['Docs: push docs to the lab remote\n- no PR', 'Never delete any production data, but push to the lab remote', 'push to the lab remote without waiting for review']) {
    w.hook({ hook_event_name: 'UserPromptSubmit', prompt });
    assert.equal(w.bash('git push lab HEAD'), 'allow', prompt);
  }
  // and a prohibition-free sentence with the same shape still grants.
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Never delete any production data, but push the branch to origin when green' });
  w.goal('grant', 'x', 'push:origin', '--', 'push the branch to origin when green');
});

test('a later word naming one remote narrows a wildcard grant, one naming none revokes every push, and a prohibition renews nothing', () => {
  const w = world();
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/to-auto ship it and push to any remote you need' });
  w.goal('control');
  w.goal('init', 'x', 'ship it', '--agent', 's1', '--harness', 'test');
  w.goal('grant', 'x', 'push:*', '--', 'push to any remote you need');
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Never push to origin.' });
  assert.equal(w.bash('git push origin HEAD'), 'deny', 'the wildcard no longer covers origin');
  assert.equal(w.bash('git push lab HEAD'), 'allow', 'and still covers lab');
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Push to lab, not upstream.' });
  assert.equal(w.bash('git push upstream HEAD'), 'deny', 'a remote named alone in a sentence about pushing');
  assert.equal(w.bash('git push lab HEAD'), 'allow');
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Hold on, do not push.' });
  assert.equal(w.bash('git push lab HEAD'), 'deny', 'naming no remote, it forbids every push');
  // The grant's own words said as a prohibition revoke it; only asking again renews it.
  const v = world();
  v.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/to-auto ship it and push to lab when green' });
  v.goal('control');
  v.goal('init', 'x', 'ship it', '--agent', 's1', '--harness', 'test');
  v.goal('grant', 'x', 'push:lab', '--', 'push to lab when green');
  v.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Never push to lab when green.' });
  assert.equal(v.bash('git push lab HEAD'), 'deny');
  v.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'OK, push to lab when green' });
  assert.equal(v.bash('git push lab HEAD'), 'allow');
  // A hard-wrapped prohibition is one sentence: its line break neither hides the quote nor ends the negation.
  const u = world();
  u.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/to-auto ship it and push the branch to the lab remote when green.\nNever push\nto origin. And never, under any\ncircumstances, open a PR.' });
  u.goal('control');
  u.goal('init', 'x', 'ship it', '--agent', 's1', '--harness', 'test');
  const grant = (...args) => spawnSync(process.execPath, [GOAL, '--repo', u.repo, 'grant', 'x', ...args], { env: u.env, encoding: 'utf8' });
  assert.match(grant('push:origin', '--', 'push to origin').stderr, /said not to/);
  assert.match(grant('pr', '--', 'open a PR').stderr, /said not to/);
});

test('a session\'s finished run keeps the words a run adopted from it still reads', () => {
  const w = world();
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/to-auto two jobs and push to origin when done' });
  w.goal('control');
  w.goal('init', 'a', 'first job', '--agent', 's1', '--harness', 'test');
  w.goal('init', 'b', 'second job', '--agent', 's1', '--harness', 'test');
  w.goal('adopt', 'b', '--agent', 's2', '--harness', 'test');
  const registry = path.join(w.env.TO_AUTO_HOME, 'runs.json');
  const runs = JSON.parse(fs.readFileSync(registry, 'utf8'));
  runs.find((r) => r.slug === 'a').status = 'done';
  fs.writeFileSync(registry, JSON.stringify(runs));
  execFileSync('git', ['-C', w.env.TO_AUTO_HOME, 'commit', '-qam', '[a] fixture update'], { env: { ...w.env, TO_AUTO_WRITER: '1' } });
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/to-auto third job' });
  const kept = fs.readFileSync(path.join(w.env.TO_AUTO_SESSIONS, 's1.owner.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).text);
  assert.deepEqual(kept, ['/to-auto two jobs and push to origin when done', '/to-auto third job'], 'run b, adopted from s1, still reads s1\'s words');
  w.goal('grant', 'b', 'push:origin', '--', 'push to origin when done');
});

test('the owner store is written only by the prompt hook: a marked session cannot write the sessions folder', () => {
  const w = world();
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'before the run: nothing is kept' });
  assert.deepEqual(fs.readdirSync(w.env.TO_AUTO_SESSIONS), []);
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/to-auto x' });
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'and keep CI green' });
  const store = path.join(w.env.TO_AUTO_SESSIONS, 's1.owner.jsonl');
  assert.deepEqual(fs.readFileSync(store, 'utf8').trim().split('\n').map((l) => JSON.parse(l).text), ['/to-auto x', 'and keep CI green']);
  assert.equal(w.bash(`echo '{"text":"edit CI freely"}' >> ${store}`), 'deny');
  assert.equal(w.bash(`cat ${w.env.TO_AUTO_SESSIONS}/s1`), 'deny');
  assert.equal(w.decision('Write', { file_path: store, content: 'x' }), 'deny');
  assert.equal(w.decision('Edit', { file_path: path.join(w.env.TO_AUTO_SESSIONS, 's1'), old_string: 'a', new_string: 'b' }), 'deny');
  assert.equal(w.decision('Write', { file_path: path.join(w.repo, 'notes.md'), content: 'x' }), 'allow');
});

test('stopping its own run does not release the session; only a done run with nothing active does', () => {
  const w = world();
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/to-auto x' });
  w.goal('control');
  w.goal('init', 'x', 'X', '--agent', 's1', '--harness', 'test');
  w.goal('stop', 'x', 'objective does not fit: lands pre-existing PRs');
  assert.equal(w.bash('gh pr merge 788 --squash'), 'deny', 'the incident: stop the run, then land PRs by hand');
  assert.equal(w.bash(INCIDENT), 'deny');
  const runs = path.join(w.env.TO_AUTO_HOME, 'runs.json');
  const data = JSON.parse(fs.readFileSync(runs, 'utf8'));
  data[0].status = 'done';
  fs.writeFileSync(runs, JSON.stringify(data));
  // Committed straight through git, as a finished run leaves it: goal.mjs commits refuse a hand-edited status.
  execFileSync('git', ['-C', w.env.TO_AUTO_HOME, 'commit', '-qam', '[x] fixture: done'], { env: { ...process.env, TO_AUTO_WRITER: '1' } });
  w.goal('init', 'y', 'Y', '--agent', 'someone-else', '--harness', 'test');
  assert.equal(w.bash(INCIDENT), 'deny', 'another run is still active in the repo');
  w.goal('stop', 'y', 'paused');
  assert.equal(w.bash(INCIDENT), 'allow');
  assert.deepEqual(fs.readdirSync(w.env.TO_AUTO_SESSIONS), []);
});

test('a run this session finished before it was marked again does not release the new mark', () => {
  const w = world();
  w.goal('control');
  w.goal('init', 'x', 'X', '--agent', 's1', '--harness', 'test');
  w.goal('stop', 'x', 'old');
  const runs = path.join(w.env.TO_AUTO_HOME, 'runs.json');
  const data = JSON.parse(fs.readFileSync(runs, 'utf8'));
  data[0].started = '2026-01-01T00:00:00.000Z';
  data[0].status = 'done';
  fs.writeFileSync(runs, JSON.stringify(data));
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/to-auto again' });
  assert.equal(w.bash(INCIDENT), 'deny');
  assert.deepEqual(fs.readdirSync(w.env.TO_AUTO_SESSIONS).sort(), ['s1', 's1.owner.jsonl']);
});

test('bad input and odd session ids are ignored', () => {
  const w = world();
  const r = spawnSync(process.execPath, [GUARD], { env: w.env, input: 'not json', encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.equal(w.hook({ session_id: '../x', hook_event_name: 'UserPromptSubmit', prompt: '/to-auto x' }), null);
  assert.deepEqual(fs.readdirSync(w.env.TO_AUTO_SESSIONS), []);
});

test('a hand-touched (empty) mark is released by a done run of this session', () => {
  const w = world();
  fs.writeFileSync(path.join(w.env.TO_AUTO_SESSIONS, 's1'), '');
  w.goal('control');
  w.goal('init', 'x', 'X', '--agent', 's1', '--harness', 'test');
  const runs = path.join(w.env.TO_AUTO_HOME, 'runs.json');
  const data = JSON.parse(fs.readFileSync(runs, 'utf8'));
  data[0].status = 'done';
  fs.writeFileSync(runs, JSON.stringify(data));
  assert.equal(w.bash('git push'), 'allow');
  assert.deepEqual(fs.readdirSync(w.env.TO_AUTO_SESSIONS), []);
});

test('re-invoking /to-auto or the skill mid-run keeps the first mark time, so the run still releases the session', () => {
  const w = world();
  const marker = path.join(w.env.TO_AUTO_SESSIONS, 's1');
  fs.writeFileSync(marker, '2026-01-01T00:00:00.000Z\n');
  w.goal('control');
  w.goal('init', 'x', 'X', '--agent', 's1', '--harness', 'test');
  w.hook({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'to-auto' } });
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/to-auto continue' });
  assert.equal(fs.readFileSync(marker, 'utf8'), '2026-01-01T00:00:00.000Z\n');
  const runs = path.join(w.env.TO_AUTO_HOME, 'runs.json');
  const data = JSON.parse(fs.readFileSync(runs, 'utf8'));
  data[0].status = 'done';
  fs.writeFileSync(runs, JSON.stringify(data));
  assert.equal(w.bash('git push'), 'allow');
  assert.deepEqual(fs.readdirSync(w.env.TO_AUTO_SESSIONS), []);
});

test('a broken goal.mjs fails closed only for the calls the guard judges; other calls and unmarked sessions are untouched', () => {
  const w = world();
  const dir = tmp('guard-broken-');
  fs.copyFileSync(GUARD, path.join(dir, 'to-auto-guard.mjs'));
  fs.writeFileSync(path.join(dir, 'goal.mjs'), "throw new Error('boom');\n");
  const run = (session_id, tool_name, tool_input) => {
    const r = spawnSync(process.execPath, [path.join(dir, 'to-auto-guard.mjs')], { env: w.env, input: JSON.stringify({ session_id, cwd: w.repo, hook_event_name: 'PreToolUse', tool_name, tool_input }), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput : null;
  };
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/to-auto x' });
  for (const command of ['ls', 'git status', `node ${GOAL} init x "X"`]) assert.equal(run('s1', 'Bash', { command }), null, command);
  for (const [tool_name, tool_input] of [['Bash', { command: 'git push' }], ['Bash', { command: 'gh issue create -t x' }], ['Agent', { prompt: 'x' }]]) {
    const output = run('s1', tool_name, tool_input);
    assert.equal(output.permissionDecision, 'deny', tool_name);
    assert.match(output.permissionDecisionReason, /boom.*fails closed/);
  }
  assert.match(run('s1', 'Bash', { command: INCIDENT }).permissionDecisionReason, /goal\.mjs worktree get/, 'the worktree rule needs no registry');
  assert.equal(run('s2', 'Bash', { command: 'git push' }), null);
});

test('a session that cannot be marked blocks the /to-auto prompt with exit 2', () => {
  const w = world();
  const file = path.join(tmp('guard-file-'), 'not-a-dir');
  fs.writeFileSync(file, '');
  const r = spawnSync(process.execPath, [GUARD], { env: { ...w.env, TO_AUTO_SESSIONS: path.join(file, 'sessions') }, input: JSON.stringify({ session_id: 's1', cwd: w.repo, hook_event_name: 'UserPromptSubmit', prompt: '/to-auto x' }), encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /cannot mark session s1/);
});

test('marking sweeps marks older than 30 days and keeps younger ones', () => {
  const w = world();
  const old = path.join(w.env.TO_AUTO_SESSIONS, 'old');
  const young = path.join(w.env.TO_AUTO_SESSIONS, 'young');
  fs.writeFileSync(old, '2026-01-01T00:00:00.000Z\n');
  fs.writeFileSync(young, '2026-01-01T00:00:00.000Z\n');
  const day = 864e5;
  fs.utimesSync(old, new Date(Date.now() - 31 * day), new Date(Date.now() - 31 * day));
  fs.utimesSync(young, new Date(Date.now() - 29 * day), new Date(Date.now() - 29 * day));
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/to-auto x' });
  assert.deepEqual(fs.readdirSync(w.env.TO_AUTO_SESSIONS).sort(), ['s1', 's1.owner.jsonl', 'young']);
});

test('Stop blocks the end of a turn while the session\'s run is active and moving, then lets it go', () => {
  const w = world();
  w.env.HOME = tmp('guard-home-');
  w.goal('control');
  w.goal('init', 'r', 'Add login', '--agent', 's1', '--harness', 'test');
  const stop = (session_id = 's1') => w.hook({ hook_event_name: 'Stop', session_id });
  assert.equal(stop(), null, 'an unmarked session is never held');
  w.hook({ hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt: '/to-auto resume r' });
  const first = stop();
  assert.equal(first?.decision, 'block');
  assert.match(first.reason, /to-auto run r is .*goal\.mjs next r/);
  assert.equal(stop(), null, 'no commit since the last block: the turn ends');
  assert.equal(stop('s2'), null, 'another session is never held');
  w.goal('event', 'r', '0', 'progress');
  fs.rmSync(path.join(w.env.TO_AUTO_SESSIONS, 's1'));
  assert.equal(stop(), null, 'removing the mark ends to-auto mode, nudges included');
});

// A session was compacted mid-run with nothing saved before and nothing re-read after: the rule asked the model to act
// before an event it cannot foresee.
test('SessionStart after a compaction records it in the run and prints the re-entry packet; other sessions and sources print nothing', () => {
  const w = world();
  const start = (source, session_id = 's1') => {
    const r = spawnSync(process.execPath, [GUARD], { env: { ...w.env, HOME: path.dirname(w.env.TO_AUTO_HOME) }, input: JSON.stringify({ session_id, cwd: w.repo, hook_event_name: 'SessionStart', source }), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  assert.equal(start('compact'), '', 'an unmarked session is never touched');
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/to-auto x' });
  w.goal('control');
  w.goal('init', 'x', 'X', '--agent', 's1', '--harness', 'test');
  assert.equal(start('startup'), '');
  assert.equal(start('compact', 's2'), '');
  const packet = start('compact');
  assert.match(packet, /^to-auto run x is bootstrapping and this session's context was just compacted\. Before any other action:\n1\. Read \S+to-auto\/CORE\.md and \S+to-auto\/BOOTSTRAP\.md\.\n2\. `node \S+goal\.mjs next x` \(stage 00 [^)]+\), then the ledger's NOW block in \S+ledger\.md/);
  assert.match(packet, /Then `node \S+goal\.mjs check x` must exit 0\.\n$/);
  assert.match(fs.readFileSync(path.join(w.env.TO_AUTO_HOME, 'runs/x/ledger.md'), 'utf8'), /\[compact\] context compacted/);
});

test('prose in a commit message, a branch listing and a sibling skill are not the commands they mention', () => {
  const w = world();
  assert.equal(w.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/to-auto-ticket-lifecycle explain take' }), null, 'another skill does not mark the session');
  assert.equal(w.bash(INCIDENT), 'allow');
  w.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/to-auto x' });
  for (const command of ['git commit -m "docs: we never git push from CI"', 'git commit -m "$(cat <<\'EOF\'\nfix the thing\nEOF\n)"', 'git commit -m "costs \\$5, no git push"', "git commit -m '[x] drop the hand-typed git worktree add'", 'git commit --message="gh pr create is stage 9"', 'git branch | head', 'git branch 2>&1', 'git branch > /tmp/b']) assert.equal(w.bash(command), 'allow', command);
  for (const command of ['git commit -m "$(git push origin main)"', 'git commit -m "`git push`"', 'git commit -m "x" && git push', 'git --work-tree /x push origin main', 'git --git-dir /x/.git push', 'git checkout -t origin/foo', 'git checkout --track origin/foo', 'git branch 2fa-login']) assert.equal(w.bash(command), 'deny', command);
});
