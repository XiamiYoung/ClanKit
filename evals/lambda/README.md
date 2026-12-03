# Local Lambda evaluator executor

This service uses the official AWS Lambda Node.js 24 image and its Runtime
Interface Emulator (RIE). The vendored `code-based-eval-handler.mjs` is unmodified
Langfuse v4.78.0 source from
https://github.com/langfuse/langfuse/blob/v4.78.0/scripts/code-eval-runners/node/code-based-eval-handler.mjs
(upstream MIT license).

Langfuse's `aws-lambda` dispatcher calls a small internal Invoke API bridge,
which forwards requests to RIE. Evaluator definitions remain in Langfuse. This
is a local Lambda emulator, not an AWS deployment or a full AWS service emulator.
No real AWS credentials, paid Lambda functions, host filesystem mounts, or
published executor ports are used. The evaluator container has an internal-only
Docker network, a read-only filesystem, bounded memory/CPU, and a fresh worker
thread with a two-second timeout per invocation. This is suitable for trusted
local evaluator code, not multi-tenant execution of hostile code.

Deployment on this machine:

```sh
cd /home/young/services/langfuse
docker compose -f compose.yaml -f compose.override.yaml up -d --build
```

`compose.override.yaml` is automatically loaded by subsequent plain
`docker compose up -d` commands. Copy the files in this directory to the service's
`lambda/` directory and the override to the service root before first startup.

The TypeScript evaluator runtime is available. The dispatcher also advertises
Python templates, but no Python Lambda function is installed in this local
deployment. Select TypeScript when creating evaluators.

Verify bridge routing with `node --test evals/lambda/invoke-bridge.test.mjs`.
