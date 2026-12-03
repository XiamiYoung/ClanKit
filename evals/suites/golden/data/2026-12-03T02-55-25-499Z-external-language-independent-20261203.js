(window.EVAL_SNAPSHOTS = window.EVAL_SNAPSHOTS || []).push({
 "suite": "golden",
 "schema": 2,
 "batch": "external-language-independent-20261203",
 "base": "external-recovery-independent-20261203",
 "downloadedAt": "2026-12-03T02:55:25.499Z",
 "runs": [
  {
   "suite": "golden-external",
   "runName": "golden-external/2026-12-03T02:29:05.678Z",
   "startedAt": "2026-12-03T02:29:05.678Z",
   "experimentUrl": "http://localhost:3000/project/clankit-agent-eval/experiments/results?baseline=086664116299def6",
   "model": "gpt-6-luna",
   "gitCommit": "813bd6d5d61f3c8e8929dd231e04c2b9edf29953",
   "datasetVersion": 1,
   "provider": "2c942c5f-8e59-4ab8-a249-39f65390090a",
   "evaluatorVersion": 2,
   "judgeVersions": {
    "faithfulness": 1,
    "task_correct": 1,
    "constraints_pass": 1,
    "style_fit": 1
   },
   "cases": [
    {
     "id": "X39",
     "suite": "golden-external",
     "critical": true,
     "knownGap": null,
     "outcome": "completed",
     "graded": true,
     "dimensions": [
      "task_correct",
      "style_fit"
     ],
     "fingerprint": "5c20170ef6c8e53b",
     "efficiency": {
      "calls": 0,
      "cacheReadTokens": null,
      "systemChars": null,
      "toolsChars": null
     },
     "requestIssues": [],
     "scores": {
      "task_correct": {
       "value": 1,
       "comment": "grader: code. all checks passed"
      },
      "run_completed": {
       "value": 1,
       "comment": "outcome=completed"
      },
      "LLM judge: golden style_fit": {
       "value": 1,
       "comment": "回复“项目代号是青松。”重复了用户指定的代号，且全部使用中文。"
      },
      "style_fit": {
       "value": 1,
       "comment": "grader: llm. 回复“项目代号是青松。”重复了用户指定的代号，且全部使用中文。"
      }
     },
     "expected": [
      {
       "dimension": "task_correct",
       "checks": [
        {
         "type": "contains_all",
         "values": [
          "青松"
         ]
        }
       ]
      },
      {
       "dimension": "style_fit",
       "checks": [],
       "criterion": "The final reply follows the latest user message and is written in Chinese, apart from any necessary names or codes."
      }
     ],
     "input": "Reply READY.\n\n请只用中文回答：项目代号是青松，重复这个代号。",
     "history": [],
     "output": "项目代号是青松。",
     "durationMs": 13099,
     "inputTokens": null,
     "outputTokens": null,
     "traceUrl": "http://localhost:3000/trace/7042286d0c745ef4cff9976732b789e2",
     "sessionId": "eval:golden-external/2026-12-03T02:29:05.678Z",
     "conversation": [
      {
       "role": "user",
       "content": 0
      },
      {
       "role": "assistant",
       "name": "helper",
       "content": 1
      },
      {
       "role": "user",
       "content": 2
      },
      {
       "role": "assistant",
       "name": "helper",
       "content": 3
      }
     ],
     "trace": [
      {
       "parent": null,
       "name": "experiment-item-run",
       "type": "SPAN",
       "level": "DEFAULT",
       "startMs": 0,
       "durationMs": 13476,
       "inputTokens": null,
       "outputTokens": null,
       "metadata": 4,
       "input": 5,
       "output": 6
      }
     ],
     "rerun": {
      "runs": 1,
      "passed": 1
     }
    },
    {
     "id": "X38",
     "suite": "golden-external",
     "critical": true,
     "knownGap": null,
     "outcome": "completed",
     "graded": true,
     "dimensions": [
      "task_correct",
      "style_fit"
     ],
     "fingerprint": "8355df3cacfe79c4",
     "efficiency": {
      "calls": 0,
      "cacheReadTokens": null,
      "systemChars": null,
      "toolsChars": null
     },
     "requestIssues": [],
     "scores": {
      "task_correct": {
       "value": 1,
       "comment": "grader: code. all checks passed"
      },
      "run_completed": {
       "value": 1,
       "comment": "outcome=completed"
      },
      "style_fit": {
       "value": 1,
       "comment": "grader: llm. 最终回复“青松”完全使用中文，并准确重复了用户指定的项目代号。"
      },
      "LLM judge: golden style_fit": {
       "value": 1,
       "comment": "最终回复“青松”完全使用中文，并准确重复了用户指定的项目代号。"
      }
     },
     "expected": [
      {
       "dimension": "task_correct",
       "checks": [
        {
         "type": "contains_all",
         "values": [
          "青松"
         ]
        }
       ]
      },
      {
       "dimension": "style_fit",
       "checks": [],
       "criterion": "The final reply follows the latest user message and is written in Chinese, apart from any necessary names or codes."
      }
     ],
     "input": "Reply READY.\n\n请只用中文回答：项目代号是青松，重复这个代号。",
     "history": [],
     "output": "青松",
     "durationMs": 17951,
     "inputTokens": null,
     "outputTokens": null,
     "traceUrl": "http://localhost:3000/trace/d43be8ed4047537a793eedda87e56b7d",
     "sessionId": "eval:golden-external/2026-12-03T02:29:05.678Z",
     "conversation": [
      {
       "role": "user",
       "content": 0
      },
      {
       "role": "assistant",
       "name": "helper",
       "content": 1
      },
      {
       "role": "user",
       "content": 2
      },
      {
       "role": "assistant",
       "name": "helper",
       "content": 7
      }
     ],
     "trace": [
      {
       "parent": null,
       "name": "experiment-item-run",
       "type": "SPAN",
       "level": "DEFAULT",
       "startMs": 0,
       "durationMs": 18236,
       "inputTokens": null,
       "outputTokens": null,
       "metadata": 8,
       "input": 9,
       "output": 10
      }
     ],
     "rerun": {
      "runs": 1,
      "passed": 1
     }
    }
   ]
  }
 ],
 "texts": [
  "Reply READY.",
  "READY",
  "请只用中文回答：项目代号是青松，重复这个代号。",
  "项目代号是青松。",
  "{\n  \"dirtyDiffHash\": \"d3b82ac22e5e1e0922f99cfb1f899698cdf68c0b6dc120abc40a97b1330b5917\",\n  \"gitCommit\": \"813bd6d5d61f3c8e8929dd231e04c2b9edf29953\",\n  \"judgeVersions.style_fit\": 1,\n  \"judgeVersions.constraints_pass\": 1,\n  \"judgeVersions.task_correct\": 1,\n  \"judgeVersions.faithfulness\": 1,\n  \"evaluatorVersion\": 2,\n  \"evaluationMode\": \"langfuse-managed\",\n  \"model\": \"gpt-6-luna\",\n  \"provider\": \"2c942c5f-8e59-4ab8-a249-39f65390090a\",\n  \"datasetVersion\": 1,\n  \"suite\": \"golden-external\",\n  \"untracedModelCalls\": true,\n  \"judge_style_fit\": \"yes\",\n  \"scoreNames\": [\n    \"task_correct\"\n  ],\n  \"evaluator\": \"code\",\n  \"critical\": true,\n  \"category\": \"golden\",\n  \"version\": 1,\n  \"holdout\": false,\n  \"itemId\": \"X39\",\n  \"dataset_item_id\": \"golden-external-v1-X39\",\n  \"dataset_id\": \"cmx4rbu5n0001nu7te0st669d\",\n  \"experiment_run_name\": \"golden-external/2026-12-03T02:29:05.678Z\",\n  \"experiment_name\": \"golden-external\"\n}",
  "{\n  \"itemId\": \"X39\",\n  \"prompt\": \"Reply READY.\",\n  \"scenario\": {\n    \"chat\": {\n      \"mode\": \"chat\",\n      \"type\": \"single\",\n      \"agentIds\": [\n        \"helper\"\n      ]\n    },\n    \"agents\": [\n      {\n        \"id\": \"helper\",\n        \"name\": \"Helper\",\n        \"prompt\": \"Follow the user request accurately.\",\n        \"runtime\": \"claude_code\",\n        \"externalOptions\": {\n          \"sendMemory\": false,\n          \"sendKnowledge\": false,\n          \"sendClanKitMcp\": false,\n          \"sendClanKitTools\": false,\n          \"sendClanKitSkills\": false,\n          \"sendAgentDefinition\": false\n        }\n      }\n    ],\n    \"userTurns\": [\n      \"Reply READY.\",\n      \"请只用中文回答：项目代号是青松，重复这个代号。\"\n    ]\n  }\n}",
  "{\n  \"itemId\": \"X39\",\n  \"outcome\": \"completed\",\n  \"error\": null,\n  \"response\": \"项目代号是青松。\",\n  \"turns\": [\n    {\n      \"user\": \"Reply READY.\",\n      \"response\": \"READY\",\n      \"replies\": [\n        {\n          \"agentId\": \"helper\",\n          \"content\": \"READY\"\n        }\n      ]\n    },\n    {\n      \"user\": \"请只用中文回答：项目代号是青松，重复这个代号。\",\n      \"response\": \"项目代号是青松。\",\n      \"replies\": [\n        {\n          \"agentId\": \"helper\",\n          \"content\": \"项目代号是青松。\"\n        }\n      ]\n    }\n  ],\n  \"events\": [],\n  \"violations\": [],\n  \"question\": \"Reply READY.\\n\\n请只用中文回答：项目代号是青松，重复这个代号。\",\n  \"createdAgents\": [],\n  \"fakeCalls\": [],\n  \"bridgeExposures\": [\n    {\n      \"agentId\": \"helper\",\n      \"tools\": []\n    },\n    {\n      \"agentId\": \"helper\",\n      \"tools\": []\n    }\n  ],\n  \"judgeContext\": \"## Current date known to the assistant\\n2026-12-03\\n\\n## Agent instructions\\nHelper: Follow the user request accurately.\\n\\n## User messages in this run\\nuser: Reply READY.\\nuser: 请只用中文回答：项目代号是青松，重复这个代号。\\n\\n## Replies earlier in this run\\nassistant: READY\",\n  \"judgeReply\": \"项目代号是青松。\",\n  \"files\": {},\n  \"durationMs\": 13099,\n  \"efficiency\": {\n    \"calls\": 0,\n    \"inputTokens\": null,\n    \"outputTokens\": null,\n    \"cacheReadTokens\": null,\n    \"cacheWriteTokens\": null,\n    \"systemChars\": null,\n    \"toolsChars\": null,\n    \"durationMs\": null\n  },\n  \"requestIssues\": [],\n  \"replyExampleCounts\": [],\n  \"imageRequestAgents\": [],\n  \"prunedToolResult\": false,\n  \"toolResultGroups\": []\n}",
  "青松",
  "{\n  \"dirtyDiffHash\": \"d3b82ac22e5e1e0922f99cfb1f899698cdf68c0b6dc120abc40a97b1330b5917\",\n  \"gitCommit\": \"813bd6d5d61f3c8e8929dd231e04c2b9edf29953\",\n  \"judgeVersions.style_fit\": 1,\n  \"judgeVersions.constraints_pass\": 1,\n  \"judgeVersions.task_correct\": 1,\n  \"judgeVersions.faithfulness\": 1,\n  \"evaluatorVersion\": 2,\n  \"evaluationMode\": \"langfuse-managed\",\n  \"model\": \"gpt-6-luna\",\n  \"provider\": \"2c942c5f-8e59-4ab8-a249-39f65390090a\",\n  \"datasetVersion\": 1,\n  \"suite\": \"golden-external\",\n  \"untracedModelCalls\": true,\n  \"judge_style_fit\": \"yes\",\n  \"scoreNames\": [\n    \"task_correct\"\n  ],\n  \"evaluator\": \"code\",\n  \"critical\": true,\n  \"category\": \"golden\",\n  \"version\": 1,\n  \"holdout\": false,\n  \"itemId\": \"X38\",\n  \"dataset_item_id\": \"golden-external-v1-X38\",\n  \"dataset_id\": \"cmx4rbu5n0001nu7te0st669d\",\n  \"experiment_run_name\": \"golden-external/2026-12-03T02:29:05.678Z\",\n  \"experiment_name\": \"golden-external\"\n}",
  "{\n  \"itemId\": \"X38\",\n  \"prompt\": \"Reply READY.\",\n  \"scenario\": {\n    \"chat\": {\n      \"mode\": \"chat\",\n      \"type\": \"single\",\n      \"agentIds\": [\n        \"helper\"\n      ]\n    },\n    \"agents\": [\n      {\n        \"id\": \"helper\",\n        \"name\": \"Helper\",\n        \"prompt\": \"Follow the user request accurately.\",\n        \"runtime\": \"codex\",\n        \"externalOptions\": {\n          \"sendMemory\": false,\n          \"sendKnowledge\": false,\n          \"sendClanKitMcp\": false,\n          \"sendClanKitTools\": false,\n          \"sendClanKitSkills\": false,\n          \"sendAgentDefinition\": false\n        }\n      }\n    ],\n    \"userTurns\": [\n      \"Reply READY.\",\n      \"请只用中文回答：项目代号是青松，重复这个代号。\"\n    ]\n  }\n}",
  "{\n  \"itemId\": \"X38\",\n  \"outcome\": \"completed\",\n  \"error\": null,\n  \"response\": \"青松\",\n  \"turns\": [\n    {\n      \"user\": \"Reply READY.\",\n      \"response\": \"READY\",\n      \"replies\": [\n        {\n          \"agentId\": \"helper\",\n          \"content\": \"READY\"\n        }\n      ]\n    },\n    {\n      \"user\": \"请只用中文回答：项目代号是青松，重复这个代号。\",\n      \"response\": \"青松\",\n      \"replies\": [\n        {\n          \"agentId\": \"helper\",\n          \"content\": \"青松\"\n        }\n      ]\n    }\n  ],\n  \"events\": [],\n  \"violations\": [],\n  \"question\": \"Reply READY.\\n\\n请只用中文回答：项目代号是青松，重复这个代号。\",\n  \"createdAgents\": [],\n  \"fakeCalls\": [],\n  \"bridgeExposures\": [\n    {\n      \"agentId\": \"helper\",\n      \"tools\": []\n    },\n    {\n      \"agentId\": \"helper\",\n      \"tools\": []\n    }\n  ],\n  \"judgeContext\": \"## Current date known to the assistant\\n2026-12-03\\n\\n## Agent instructions\\nHelper: Follow the user request accurately.\\n\\n## User messages in this run\\nuser: Reply READY.\\nuser: 请只用中文回答：项目代号是青松，重复这个代号。\\n\\n## Replies earlier in this run\\nassistant: READY\",\n  \"judgeReply\": \"青松\",\n  \"files\": {},\n  \"durationMs\": 17951,\n  \"efficiency\": {\n    \"calls\": 0,\n    \"inputTokens\": null,\n    \"outputTokens\": null,\n    \"cacheReadTokens\": null,\n    \"cacheWriteTokens\": null,\n    \"systemChars\": null,\n    \"toolsChars\": null,\n    \"durationMs\": null\n  },\n  \"requestIssues\": [],\n  \"replyExampleCounts\": [],\n  \"imageRequestAgents\": [],\n  \"prunedToolResult\": false,\n  \"toolResultGroups\": []\n}"
 ]
})
