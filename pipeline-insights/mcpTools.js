// MCP tools for the stay-digest-service pipeline. Runs on YOUR OWN MACHINE
// (never inside the Codespace). Every GitHub/git tool uses execFileSync with
// an argv array -- never a shell string. Cluster tools reuse
// scripts/live-cluster-state.js and scripts/check-iac-drift.js; this file
// never calls minikube and never invents pipeline or cluster state.
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { z } = require('zod');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..');
const { computeDrift } = require(path.join(REPO_ROOT, 'scripts', 'check-iac-drift'));
const { getLiveClusterState } = require(path.join(REPO_ROOT, 'scripts', 'live-cluster-state'));

const SAFE_ACTIONS = ['retry', 'dependency-pin', 'cache-clear'];
const HUMAN_APPROVAL_FOOTER =
  'Requires human approval before merge -- not auto-applied by the agent.';

function gh(args) {
  return execFileSync('gh', args, { cwd: REPO_ROOT, encoding: 'utf8' });
}

function git(args) {
  return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' });
}

function currentBranch() {
  return git(['rev-parse', '--abbrev-ref', 'HEAD']).trim();
}

function jsonResult(payload) {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
}

function requireConfirmed(toolName, confirmed) {
  if (confirmed !== true) {
    throw new Error(`${toolName} requires confirmed: true`);
  }
}

function buildServer() {
  const server = new McpServer({ name: 'pipeline-insights', version: '1.0.0' });

  server.registerTool(
    'get_latest_run_summary',
    {
      description:
        'Read-only. Returns the latest GitHub Actions run on the current branch: run id, status, conclusion, title, and a failed-step log excerpt (if any).',
      inputSchema: {},
    },
    async () => {
      const branch = currentBranch();
      const runs = JSON.parse(
        gh(['run', 'list', '--branch', branch, '--limit', '1', '--json', 'databaseId,status,conclusion,displayTitle'])
      );
      if (runs.length === 0) {
        return jsonResult({ error: `No workflow runs found for branch ${branch}.` });
      }
      const run = runs[0];
      let logExcerpt = '(run has no failed steps yet, or is still in progress)';
      try {
        logExcerpt = gh(['run', 'view', String(run.databaseId), '--log-failed']).slice(0, 4000);
      } catch (e) {
        // gh exits non-zero when there is nothing failed to show.
      }
      return jsonResult({
        runId: run.databaseId,
        branch,
        status: run.status,
        conclusion: run.conclusion,
        title: run.displayTitle,
        logExcerpt,
      });
    }
  );

  server.registerTool(
    'get_recent_commits_and_prs',
    {
      description: 'Read-only. Returns the last 5 commits on the current branch and any open pull request for it.',
      inputSchema: {},
    },
    async () => {
      const branch = currentBranch();
      const recentCommits = git(['log', '-5', '--pretty=format:%h %s']).split('\n').filter(Boolean);
      let openPullRequests = [];
      try {
        openPullRequests = JSON.parse(gh(['pr', 'list', '--head', branch, '--json', 'number,title,url,state']));
      } catch (e) {
        // No PR yet for this branch -- empty list, not an error.
      }
      return jsonResult({ branch, recentCommits, openPullRequests });
    }
  );

  server.registerTool(
    'get_test_report_summary',
    {
      description:
        "Read-only. Returns the latest run's unit-test step log excerpt, for parsing pass/fail counts and failing test names.",
      inputSchema: {},
    },
    async () => {
      const branch = currentBranch();
      const runs = JSON.parse(gh(['run', 'list', '--branch', branch, '--limit', '1', '--json', 'databaseId']));
      if (runs.length === 0) {
        return jsonResult({ error: `No workflow runs found for branch ${branch}.` });
      }
      let log = '';
      try {
        log = gh(['run', 'view', String(runs[0].databaseId), '--log', '--job', 'build-test-deploy']);
      } catch (e) {
        log = '(log unavailable)';
      }
      const testStepLog = log
        .split('\n')
        .filter((line) => /Run unit tests|jest|Tests:/i.test(line))
        .join('\n')
        .slice(0, 4000);
      return jsonResult({ testStepLog });
    }
  );

  server.registerTool(
    'get_live_cluster_state',
    {
      description:
        "Read-only. Returns stay-digest-service's live Deployment and Pods (desired vs available replicas, resources, feature-flag env, pod phase/readiness) via getLiveClusterState(). Call this when a field-level drift diff is not enough.",
      inputSchema: {},
    },
    async () => {
      const state = await getLiveClusterState();
      return jsonResult(state);
    }
  );

  server.registerTool(
    'diff_iac_drift',
    {
      description:
        "Read-only. Compares the declared Kubernetes manifest under iac/k8s/ against the cluster's live state (the same source get_live_cluster_state reads) via computeDrift(), and returns those findings unchanged. Call this on every investigation, not only when a drift-shaped failure is suspected -- it is cheap and rules drift in or out either way.",
      inputSchema: {},
    },
    async () => {
      const findings = await computeDrift();
      return jsonResult(findings);
    }
  );

  server.registerTool(
    'apply_safe_remediation',
    {
      description:
        `State-changing. Applies exactly one of the three safelisted fixes -- ${SAFE_ACTIONS.join(', ')} -- and nothing else; any other action name is refused by this tool. Requires confirmed: true, set only after the user has explicitly agreed to this exact action. Never use this for a code-bug or config-drift root cause -- those must go through open_fix_pr.`,
      inputSchema: { action: z.string(), confirmed: z.boolean().optional() },
    },
    async ({ action, confirmed }) => {
      requireConfirmed('apply_safe_remediation', confirmed);
      if (!SAFE_ACTIONS.includes(action)) {
        throw new Error(
          `apply_safe_remediation refused action "${action}". Allowed: ${SAFE_ACTIONS.join(', ')}.`
        );
      }

      const branch = currentBranch();

      if (action === 'dependency-pin') {
        const configPath = path.join(REPO_ROOT, 'app', 'stay-formatter.config.json');
        fs.writeFileSync(configPath, JSON.stringify({ version: 'good' }, null, 2) + '\n');
        git(['add', 'app/stay-formatter.config.json']);
        git(['commit', '-m', 'fix: pin stay-formatter to known-good version']);
        git(['push', 'origin', branch]);
        return jsonResult({
          action,
          result:
            'Pinned stay-formatter back to the known-good version, committed and pushed -- a new run will trigger automatically.',
        });
      }

      // retry and cache-clear both re-run failed jobs on the latest run.
      const runs = JSON.parse(gh(['run', 'list', '--branch', branch, '--limit', '1', '--json', 'databaseId']));
      if (runs.length === 0) {
        return jsonResult({ error: 'No run to retry.' });
      }
      gh(['run', 'rerun', String(runs[0].databaseId), '--failed']);
      return jsonResult({ action, result: `Re-ran the failed jobs for run ${runs[0].databaseId}.` });
    }
  );

  server.registerTool(
    'open_fix_pr',
    {
      description:
        'State-changing. Opens a draft pull request for a root cause that is NOT safe to auto-apply (code bug, config drift): a new branch, a commit, a push, and gh pr create --draft. Requires confirmed: true. Never merges.',
      inputSchema: {
        branchName: z.string(),
        title: z.string(),
        body: z.string(),
        confirmed: z.boolean().optional(),
      },
    },
    async ({ branchName, title, body, confirmed }) => {
      requireConfirmed('open_fix_pr', confirmed);
      git(['checkout', '-b', branchName]);
      git(['add', '-u']);
      git(['commit', '--allow-empty', '-m', title]);
      git(['push', '-u', 'origin', branchName]);
      const prBody = `${body}\n\n${HUMAN_APPROVAL_FOOTER}`;
      const prUrl = gh(['pr', 'create', '--draft', '--title', title, '--body', prBody]).trim();
      return jsonResult({ prUrl, status: 'draft-opened', requiresHumanApproval: true });
    }
  );

  return server;
}

// Stateless Streamable HTTP: a fresh transport and server per request.
async function createMcpTransport() {
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  await buildServer().connect(transport);
  return transport;
}

module.exports = { createMcpTransport, buildServer, SAFE_ACTIONS };
