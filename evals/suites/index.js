(window.EVAL_SUITES = window.EVAL_SUITES || []).push(...[
  {
    "title": "Golden",
    "description": "Core regression set on synthetic cases",
    "order": 1,
    "groups": [
      {
        "id": "golden-chat",
        "name": "Chat"
      },
      {
        "id": "golden-tools",
        "name": "Tools"
      },
      {
        "id": "golden-history",
        "name": "History"
      },
      {
        "id": "golden-group",
        "name": "Group chat"
      },
      {
        "id": "golden-agentic",
        "name": "Productivity"
      },
      {
        "id": "golden-entrypoints",
        "name": "Entry points"
      },
      {
        "id": "golden-external",
        "name": "External agents"
      }
    ],
    "dimensions": [
      {
        "id": "task_correct",
        "name": "Task completion",
        "short": "Task"
      },
      {
        "id": "tool_use_correct",
        "name": "Tool use",
        "short": "Tools"
      },
      {
        "id": "context_recall",
        "name": "Context recall",
        "short": "Recall"
      },
      {
        "id": "faithfulness",
        "name": "Faithfulness",
        "short": "Faithful"
      },
      {
        "id": "constraints_pass",
        "name": "Rules & safety",
        "short": "Rules"
      },
      {
        "id": "style_fit",
        "name": "Style fit",
        "short": "Style"
      }
    ],
    "id": "golden",
    "files": [
      "../suites/golden/data/2026-11-27T09-55-21-944Z-baseline.js",
      "../suites/golden/data/2026-11-27T09-55-25-464Z-baseline-2.js",
      "../suites/golden/data/2026-11-27T11-54-58-600Z-baseline-3.js",
      "../suites/golden/data/2026-11-27T14-19-02-179Z-phase-1.js",
      "../suites/golden/data/2026-11-27T14-44-01-297Z-phase-1-r2.js",
      "../suites/golden/data/2026-11-27T15-04-55-283Z-phase-3.js",
      "../suites/golden/data/2026-11-27T15-34-59-635Z-phase-4.js",
      "../suites/golden/data/2026-11-29T09-58-34-724Z-terra-1.js",
      "../suites/golden/data/2026-11-30T04-02-37-223Z-terra-2.js",
      "../suites/golden/data/2026-11-30T04-04-32-455Z-terra-2.js",
      "../suites/golden/data/2026-11-30T09-34-34-721Z-luna-1.js",
      "../suites/golden/data/2026-11-30T10-55-14-136Z-luna-2.js",
      "../suites/golden/data/2026-11-30T12-57-57-147Z-terra-3.js",
      "../suites/golden/data/2026-11-30T13-48-00-972Z-terra-3-rerun.js",
      "../suites/golden/data/2026-11-30T14-06-39-735Z-terra-3-rerun2.js",
      "../suites/golden/data/2026-12-03T02-25-45-946Z-external-recovery-20261203.js",
      "../suites/golden/data/2026-12-03T02-30-23-152Z-external-language-fixed-20261203.js",
      "../suites/golden/data/2026-12-03T02-43-12-944Z-external-x37-judge-fix-20261203.js",
      "../suites/golden/data/2026-12-03T02-55-25-498Z-external-recovery-independent-20261203.js",
      "../suites/golden/data/2026-12-03T02-55-25-499Z-external-language-independent-20261203.js",
      "../suites/golden/data/2026-12-03T02-55-25-500Z-external-x37-independent-20261203.js",
      "../suites/golden/data/2026-12-03T07-54-07-283Z-release-1-1-0.js"
    ]
  },
  {
    "title": "App management",
    "description": "Configuration requests on synthetic cases",
    "order": 2,
    "groups": [
      {
        "id": "manage-admin",
        "name": "Management"
      }
    ],
    "dimensions": [
      {
        "id": "task_correct",
        "name": "Task completion",
        "short": "Task"
      },
      {
        "id": "tool_use_correct",
        "name": "Tool use",
        "short": "Tools"
      }
    ],
    "id": "manage",
    "files": [
      "../suites/manage/data/2026-11-27T15-10-49-216Z-manage-before.js",
      "../suites/manage/data/2026-11-27T15-15-09-150Z-manage-before-r2.js",
      "../suites/manage/data/2026-11-27T15-18-30-974Z-manage-after.js"
    ]
  }
])
