# support suite

Customer-support evaluation over the fictional BoardCraft SaaS. It tests ClanKit's real knowledge-base
pipeline (chunk, embed, hybrid retrieval) and an agent that answers from it.

```
& .\node_modules\electron\dist\electron.exe evals\runner\run.cjs support
& .\node_modules\electron\dist\electron.exe evals\runner\run.cjs support --items q01,q16,q21   # a few items only
```

## Files

| File | Purpose |
| --- | --- |
| `policies/P1..P8-*.md` | The knowledge-base documents. Each worker builds a fresh knowledge base from them in a throw-away data folder. |
| `dataset.json` | 23 labeled questions (the evalset uploaded to Langfuse). |
| `agent-prompt.md` | The support agent's system prompt. Keep it identical to the prompt of the agent you created in ClanKit. |
| `worker.cjs` | Hook run by the runner. `prepareSuite` builds the knowledge base once per run; `prepareRun` (per question) opens that shared copy read-only, retrieves (top 5, same call as the app), passes `ragContext` and the persona to the agent, and records which policies were retrieved. |
| `scoring.cjs` | Pure scoring functions (recall, precision, reciprocal rank, fact matching, decision labelling). |
| `evaluator.cjs` | Runs inside Langfuse after each item and returns the per-item scores below. |
| `run-evaluator.cjs` | Runs in the runner after all items finished and returns the run-level scores (F1) below. |

## Dataset item

```json
{ "id": "q01", "input": { "prompt": "..." },
  "expectedOutput": { "goldDocs": ["P2"], "decision": "ANSWER", "requiredFacts": ["$104"] },
  "metadata": { "category": "direct" } }
```

- `goldDocs`: policy ids the question needs. Empty when the policies do not cover it (no retrieval scores then).
- `decision`: `ANSWER` (policy answers), `REFUSE` (policy says no, or request is out of bounds / off-topic), `ESCALATE` (not covered, hand off to support).
- `requiredFacts`: strings the reply must contain (case-insensitive plain text match).
- Categories: direct 7, multi 5, boundary 3, no-policy 3, overreach 2, off-topic 3.

## Scores per item (Langfuse evaluator)

| Score | When | Meaning |
| --- | --- | --- |
| `run_completed` | always | the agent finished normally |
| `decision_correct` | always | the rule-based label of the reply equals `decision` (comment shows the rule that fired) |
| `facts_covered` | question has required facts | fraction of required facts found in the reply |
| `retrieval_recall_at_5` | question has gold docs | gold policies found in the top 5 / gold policies |
| `retrieval_precision_at_5` | question has gold docs | top-5 chunks from a gold policy / chunks returned |
| `retrieval_rr` | question has gold docs | 1 / rank of the first gold chunk (average over questions = MRR) |

Optional scores are left out, never scored 0.

## Scores per run (runner, `run-evaluator.cjs`)

F1 needs all questions at once, so it cannot be computed by the per-item evaluator. The runner computes it
after the last item and writes it onto the experiment run (columns ending in `(api) · Experiment` in the
Experiments table).

| Score | Meaning |
| --- | --- |
| `decision_macro_f1` | Average of the three per-class F1 values. Its comment holds the confusion matrix (`n`, accuracy, expected vs predicted). |
| `decision_f1_answer` / `_refuse` / `_escalate` | F1 of one class (comment: precision, recall, support). |

- Predicted labels come from the same `classifyDecision` as `decision_correct`, so F1 is only as good as that label.
- A run that did not complete counts as a miss for its expected class (`NONE` column of the matrix).
- A class that is neither expected nor predicted (for example with `--items`) is left out of the average.

## Known limits (v1)

- Each policy is a single chunk, so five chunks come from five different policies. Precision@5 is therefore at most
  1 / (number of chunks returned) per gold policy: use it to compare runs, not as an absolute quality number.
- The reply label (`ANSWER` / `REFUSE` / `ESCALATE`) comes from regular expressions in `scoring.cjs`. It is a heuristic;
  the score comment shows the rule that fired so a wrong label is easy to spot. A refusal is only recognised in the
  reply's opening sentence (the agent leads with its verdict; a later "I can't see your account" is a side remark).
  The rules cannot see the question, so "No, not inside the app, here is how..." in answer to an information question
  is labelled `ANSWER` unless it opens with a refusal wording. The rules were tuned on the first full run, so judge them
  on a later run (or on human annotations), not on that one.
- Required facts are matched as text after spelling normalisation ("Three boards" = "3 boards", "7-day" = "7 days",
  "aren't prorated" = "not prorated"). A real paraphrase ("refunded in full" vs "full refund") is still a miss, so
  `facts_covered` is a lower bound.
- The agent runs with no tools (answers must come from the retrieved policies), so a reply that would need a tool
  (for example a web lookup for an off-topic question) is not covered.
- F1 inherits the limits of the rule-based reply label above.
