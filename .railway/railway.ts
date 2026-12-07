import { defineRailway, github, project, service } from "railway/iac";

// Railway setup for the two services this repo builds from its root:
// the Engosoft workspace (`Qodo`) and the standalone chat (`qodo-chat`).
// It replaces railway.json (Config-as-Code, which Railway stops reading on 2027-01-01).
//
// Named partial: this file owns only these two services. QodoAI, Postgres,
// Postgres-Chat and the volumes are left as they are; a plan or apply from
// here never changes or deletes them. See docs/QODO_CHAT.md §٤.
export const partial = "qodo-web";

export default defineRailway(() => {
  const repo = github("EyadSofian/Qodo", { branch: "main", checkSuites: false });

  // One build and start for both: npm run railway:build / railway:start pick
  // the target from QODO_APP (unset = workspace, chat = standalone chat).
  //
  // Not the usual `npm ci`, for two Railway reasons:
  // - npm ci deletes node_modules wholesale, but Railway mounts its build cache at
  //   /app/node_modules/.cache, which cannot be removed (EBUSY), so the build dies.
  // - NODE_ENV=production makes npm skip devDependencies, and the build tools
  //   (vite, typescript, tailwind) live there. --include=dev keeps them for the build.
  const build = {
    builder: "NIXPACKS",
    buildEnvironment: "V3",
    buildCommand: "npm install --include=dev --no-audit --no-fund && npm run railway:build",
  } as const;
  const deploy = {
    restartPolicyType: "ON_FAILURE",
    restartPolicyMaxRetries: 10,
  } as const;

  const workspace = service("Qodo", {
    source: repo,
    build,
    deploy,
    start: "npm run railway:start",
    healthcheck: "/api/health",
    healthcheckTimeout: 100,
    replicas: { "us-west2": 1 },
    networking: {
      privateNetworkEndpoint: "qodo",
      serviceDomains: { "qodo-production.up.railway.app": { port: 8080 } },
    },
  });

  // QODO_APP=chat is set on the service itself; variables stay unmanaged here.
  const chat = service("qodo-chat", {
    source: repo,
    build,
    deploy,
    start: "npm run railway:start",
    healthcheck: "/api/health",
    healthcheckTimeout: 100,
    replicas: { "us-west2": 1 },
    networking: {
      serviceDomains: { "qodo-chat-production.up.railway.app": {} },
    },
  });

  return project("Qodo", {
    variables: { managed: false },
    resources: [workspace, chat],
  });
});
