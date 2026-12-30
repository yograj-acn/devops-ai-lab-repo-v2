// Runs INSIDE your Codespace (minikube only exists there). Drag this file
// into the Codespace and start it with: node cluster-bridge.js
// Reach it from your machine with: gh codespace ports forward 7070:7070
//
// Read-only by design: one GET route, no writes, no kubectl apply/scale/delete.
const http = require('http');
const { execFileSync } = require('child_process');

const PORT = Number(process.env.PORT) || 7070;
const NAMESPACE = 'breezewood';
const DEPLOYMENT = 'stay-digest-service';

function minikubeKubectl(args) {
  return execFileSync('minikube', ['kubectl', '--', ...args], { encoding: 'utf8' });
}

function getLiveClusterState() {
  try {
    execFileSync('minikube', ['status'], { encoding: 'utf8' });
  } catch (e) {
    throw new Error(
      'minikube is not running in this Codespace. Start it first (Section 1): minikube start --driver=docker'
    );
  }

  const deployment = JSON.parse(
    minikubeKubectl(['get', 'deployment', DEPLOYMENT, '-n', NAMESPACE, '-o', 'json'])
  );
  const podList = JSON.parse(
    minikubeKubectl(['get', 'pods', '-n', NAMESPACE, '-l', `app=${DEPLOYMENT}`, '-o', 'json'])
  );

  const container = deployment.spec.template.spec.containers[0];
  const flagEnv = (container.env || []).find((e) => e.name === 'DIGEST_FEATURE_FLAG_INCLUDE_RATES') || {};

  return {
    deployment: DEPLOYMENT,
    namespace: NAMESPACE,
    replicasDesired: deployment.spec.replicas,
    replicasAvailable: deployment.status.availableReplicas || 0,
    resources: {
      cpuLimit: container.resources.limits.cpu,
      memoryLimit: container.resources.limits.memory,
    },
    env: { DIGEST_FEATURE_FLAG_INCLUDE_RATES: flagEnv.value },
    pods: podList.items.map((pod) => ({
      name: pod.metadata.name,
      phase: pod.status.phase,
      ready: (pod.status.containerStatuses || []).every((c) => c.ready),
    })),
    observedAt: new Date().toISOString(),
  };
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' || req.url !== '/live-cluster-state') {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Only GET /live-cluster-state is served here.' }));
    return;
  }

  try {
    const state = getLiveClusterState();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(state));
  } catch (e) {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: e.message }));
  }
});

server.listen(PORT, () => {
  console.log(`cluster-bridge listening on :${PORT} -- GET /live-cluster-state`);
});
