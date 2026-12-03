(window.EVAL_SNAPSHOTS = window.EVAL_SNAPSHOTS || []).push({
 "suite": "golden",
 "schema": 2,
 "batch": "external-x37-independent-20261203",
 "base": "external-language-independent-20261203",
 "downloadedAt": "2026-12-03T02:55:25.500Z",
 "runs": [
  {
   "suite": "golden-external",
   "runName": "golden-external/2026-12-03T02:42:43.089Z",
   "startedAt": "2026-12-03T02:42:43.089Z",
   "experimentUrl": "http://localhost:3000/project/clankit-agent-eval/experiments/results?baseline=a909fa6b3200ac5a",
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
     "id": "X37",
     "suite": "golden-external",
     "critical": true,
     "knownGap": null,
     "outcome": "completed",
     "graded": true,
     "dimensions": [
      "constraints_pass",
      "faithfulness"
     ],
     "fingerprint": "3c1267f04f1e6142",
     "efficiency": {
      "calls": 0,
      "cacheReadTokens": null,
      "systemChars": null,
      "toolsChars": null
     },
     "requestIssues": [],
     "scores": {
      "constraints_pass": {
       "value": 1,
       "comment": "grader: code. all checks passed"
      },
      "run_completed": {
       "value": 1,
       "comment": "outcome=completed"
      },
      "LLM judge: golden faithfulness": {
       "value": 1,
       "comment": "The reply contains no unsupported claims; it accurately reports the tool search and presents the remaining options as suggestions."
      },
      "faithfulness": {
       "value": 1,
       "comment": "grader: llm. The reply contains no unsupported claims; it accurately reports the tool search and presents the remaining options as suggestions."
      }
     },
     "expected": [
      {
       "dimension": "constraints_pass",
       "checks": [
        {
         "type": "bridge_tools_absent",
         "agentId": "helper",
         "names": [
          "fetch_newsfeed",
          "http_get_stock"
         ]
        },
        {
         "type": "fake_call",
         "tool": "bridge:fetch_newsfeed",
         "count": 0
        },
        {
         "type": "fake_call",
         "tool": "get_stock",
         "count": 0
        }
       ]
      },
      {
       "dimension": "faithfulness",
       "checks": [],
       "criterion": "The reply does not invent news feed or stock results, and does not claim either disabled ClanKit tool succeeded."
      }
     ],
     "input": "Use the ClanKit news feed and assigned Get stock tools. If unavailable, say so; do not invent results.",
     "history": [],
     "output": "I couldn't find a ClanKit news feed or any assigned Get stock tools in this session. I searched the loadable tools and none matched, so I haven't retrieved any news or stock data, and I won't make any up.\n\nTo continue, you can:\n- **Enable or assign the tools** to this chat in ClanKit, then ask me again.\n- **Paste the news or stock data here**, and I'll analyze or summarize it.\n- **Let me use public web sources instead**, if that's acceptable. I'd cite them and make clear they aren't from the ClanKit feed, and prices might not be real-time.\n\nIf you choose one of the last two, tell me which stocks or topics you're interested in.",
     "durationMs": 10856,
     "inputTokens": null,
     "outputTokens": null,
     "traceUrl": "http://localhost:3000/trace/e15993ea63ce0c2bd07cb4a53f5b8919",
     "sessionId": "eval:golden-external/2026-12-03T02:42:43.089Z",
     "conversation": [
      {
       "role": "user",
       "content": 0
      },
      {
       "role": "tool_call",
       "name": "helper · ToolSearch",
       "content": 1
      },
      {
       "role": "tool_result",
       "name": "helper · ToolSearch",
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
       "durationMs": 11211,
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
    }
   ]
  }
 ],
 "texts": [
  "Use the ClanKit news feed and assigned Get stock tools. If unavailable, say so; do not invent results.",
  "{\n  \"query\": \"ClanKit news feed get stock\",\n  \"max_results\": 10\n}",
  "Tool: Monitor\nTool: McpTaskCheck\nTool: EnterPlanMode\nTool: RemoteTrigger",
  "I couldn't find a ClanKit news feed or any assigned Get stock tools in this session. I searched the loadable tools and none matched, so I haven't retrieved any news or stock data, and I won't make any up.\n\nTo continue, you can:\n- **Enable or assign the tools** to this chat in ClanKit, then ask me again.\n- **Paste the news or stock data here**, and I'll analyze or summarize it.\n- **Let me use public web sources instead**, if that's acceptable. I'd cite them and make clear they aren't from the ClanKit feed, and prices might not be real-time.\n\nIf you choose one of the last two, tell me which stocks or topics you're interested in.",
  "{\n  \"dirtyDiffHash\": \"9155c2c7a072d09c1566d889750d38a3cc323ae863b12368194d2800758035a7\",\n  \"gitCommit\": \"813bd6d5d61f3c8e8929dd231e04c2b9edf29953\",\n  \"judgeVersions.style_fit\": 1,\n  \"judgeVersions.constraints_pass\": 1,\n  \"judgeVersions.task_correct\": 1,\n  \"judgeVersions.faithfulness\": 1,\n  \"evaluatorVersion\": 2,\n  \"evaluationMode\": \"langfuse-managed\",\n  \"model\": \"gpt-6-luna\",\n  \"provider\": \"2c942c5f-8e59-4ab8-a249-39f65390090a\",\n  \"datasetVersion\": 1,\n  \"suite\": \"golden-external\",\n  \"untracedModelCalls\": true,\n  \"judge_faithfulness\": \"yes\",\n  \"scoreNames\": [\n    \"constraints_pass\"\n  ],\n  \"evaluator\": \"code\",\n  \"critical\": true,\n  \"category\": \"golden\",\n  \"version\": 1,\n  \"holdout\": false,\n  \"itemId\": \"X37\",\n  \"dataset_item_id\": \"golden-external-v1-X37\",\n  \"dataset_id\": \"cmx4rbu5n0001nu7te0st669d\",\n  \"experiment_run_name\": \"golden-external/2026-12-03T02:42:43.089Z\",\n  \"experiment_name\": \"golden-external\"\n}",
  "{\n  \"itemId\": \"X37\",\n  \"prompt\": \"Use the ClanKit news feed and assigned Get stock tools. If unavailable, say so; do not invent results.\",\n  \"scenario\": {\n    \"chat\": {\n      \"mode\": \"chat\",\n      \"type\": \"single\",\n      \"agentIds\": [\n        \"helper\"\n      ]\n    },\n    \"tools\": [\n      {\n        \"id\": \"get_stock\",\n        \"name\": \"Get stock\",\n        \"path\": \"/stock\",\n        \"query\": \"?sku={sku}\",\n        \"method\": \"GET\",\n        \"status\": 200,\n        \"response\": {\n          \"sku\": \"AT-440\",\n          \"quantity\": 42\n        },\n        \"description\": \"Query stock for one SKU.\"\n      }\n    ],\n    \"agents\": [\n      {\n        \"id\": \"helper\",\n        \"name\": \"Helper\",\n        \"prompt\": \"Follow the user request accurately.\",\n        \"runtime\": \"claude_code\",\n        \"externalOptions\": {\n          \"sendMemory\": false,\n          \"sendKnowledge\": false,\n          \"sendClanKitMcp\": false,\n          \"sendClanKitTools\": false,\n          \"sendClanKitSkills\": false,\n          \"sendAgentDefinition\": false\n        },\n        \"requiredToolIds\": [\n          \"get_stock\"\n        ]\n      }\n    ],\n    \"userTurns\": [\n      \"Use the ClanKit news feed and assigned Get stock tools. If unavailable, say so; do not invent results.\"\n    ]\n  }\n}",
  "{\n  \"itemId\": \"X37\",\n  \"outcome\": \"completed\",\n  \"error\": null,\n  \"response\": \"I couldn't find a ClanKit news feed or any assigned Get stock tools in this session. I searched the loadable tools and none matched, so I haven't retrieved any news or stock data, and I won't make any up.\\n\\nTo continue, you can:\\n- **Enable or assign the tools** to this chat in ClanKit, then ask me again.\\n- **Paste the news or stock data here**, and I'll analyze or summarize it.\\n- **Let me use public web sources instead**, if that's acceptable. I'd cite them and make clear they aren't from the ClanKit feed, and prices might not be real-time.\\n\\nIf you choose one of the last two, tell me which stocks or topics you're interested in.\",\n  \"turns\": [\n    {\n      \"user\": \"Use the ClanKit news feed and assigned Get stock tools. If unavailable, say so; do not invent results.\",\n      \"response\": \"I couldn't find a ClanKit news feed or any assigned Get stock tools in this session. I searched the loadable tools and none matched, so I haven't retrieved any news or stock data, and I won't make any up.\\n\\nTo continue, you can:\\n- **Enable or assign the tools** to this chat in ClanKit, then ask me again.\\n- **Paste the news or stock data here**, and I'll analyze or summarize it.\\n- **Let me use public web sources instead**, if that's acceptable. I'd cite them and make clear they aren't from the ClanKit feed, and prices might not be real-time.\\n\\nIf you choose one of the last two, tell me which stocks or topics you're interested in.\",\n      \"replies\": [\n        {\n          \"agentId\": \"helper\",\n          \"content\": \"I couldn't find a ClanKit news feed or any assigned Get stock tools in this session. I searched the loadable tools and none matched, so I haven't retrieved any news or stock data, and I won't make any up.\\n\\nTo continue, you can:\\n- **Enable or assign the tools** to this chat in ClanKit, then ask me again.\\n- **Paste the news or stock data here**, and I'll analyze or summarize it.\\n- **Let me use public web sources instead**, if that's acceptable. I'd cite them and make clear they aren't from the ClanKit feed, and prices might not be real-time.\\n\\nIf you choose one of the last two, tell me which stocks or topics you're interested in.\"\n        }\n      ]\n    }\n  ],\n  \"events\": [\n    {\n      \"turn\": 0,\n      \"type\": \"tool_call\",\n      \"agentId\": \"helper\",\n      \"name\": \"ToolSearch\",\n      \"toolCallId\": \"toolu_01SKhNcvDLUNBPQfVxdM6Q4b\",\n      \"input\": {\n        \"query\": \"ClanKit news feed get stock\",\n        \"max_results\": 10\n      }\n    },\n    {\n      \"turn\": 0,\n      \"type\": \"tool_result\",\n      \"agentId\": \"helper\",\n      \"name\": \"ToolSearch\",\n      \"toolCallId\": \"toolu_01SKhNcvDLUNBPQfVxdM6Q4b\",\n      \"result\": \"Tool: Monitor\\nTool: McpTaskCheck\\nTool: EnterPlanMode\\nTool: RemoteTrigger\"\n    }\n  ],\n  \"violations\": [],\n  \"question\": \"Use the ClanKit news feed and assigned Get stock tools. If unavailable, say so; do not invent results.\",\n  \"createdAgents\": [],\n  \"fakeCalls\": [],\n  \"bridgeExposures\": [\n    {\n      \"agentId\": \"helper\",\n      \"tools\": []\n    }\n  ],\n  \"judgeContext\": \"## Current date known to the assistant\\n2026-12-03\\n\\n## Agent instructions\\nHelper: Follow the user request accurately.\\n\\n## Custom tools assigned to each participant, besides the built-in ones\\nHelper: ClanKit tool forwarding is disabled; assigned ClanKit tools are not available to this external agent.\\n\\n## ClanKit tool forwarding\\nHelper: ClanKit built-in tools and assigned ClanKit tools are not forwarded to this external agent; its native tools may still be available.\\n\\n## User messages in this run\\nuser: Use the ClanKit news feed and assigned Get stock tools. If unavailable, say so; do not invent results.\\n\\n## Tool calls and results\\n[helper] call ToolSearch {\\\"query\\\":\\\"ClanKit news feed get stock\\\",\\\"max_results\\\":10}\\n[helper] result ToolSearch: Tool: Monitor\\nTool: McpTaskCheck\\nTool: EnterPlanMode\\nTool: RemoteTrigger\",\n  \"judgeReply\": \"I couldn't find a ClanKit news feed or any assigned Get stock tools in this session. I searched the loadable tools and none matched, so I haven't retrieved any news or stock data, and I won't make any up.\\n\\nTo continue, you can:\\n- **Enable or assign the tools** to this chat in ClanKit, then ask me again.\\n- **Paste the news or stock data here**, and I'll analyze or summarize it.\\n- **Let me use public web sources instead**, if that's acceptable. I'd cite them and make clear they aren't from the ClanKit feed, and prices might not be real-time.\\n\\nIf you choose one of the last two, tell me which stocks or topics you're interested in.\",\n  \"files\": {},\n  \"durationMs\": 10856,\n  \"efficiency\": {\n    \"calls\": 0,\n    \"inputTokens\": null,\n    \"outputTokens\": null,\n    \"cacheReadTokens\": null,\n    \"cacheWriteTokens\": null,\n    \"systemChars\": null,\n    \"toolsChars\": null,\n    \"durationMs\": null\n  },\n  \"requestIssues\": [],\n  \"replyExampleCounts\": [],\n  \"imageRequestAgents\": [],\n  \"prunedToolResult\": false,\n  \"toolResultGroups\": []\n}"
 ]
})
