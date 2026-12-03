/**
 * LLM-as-a-judge evaluators for the "support" suite. They run inside Langfuse, next to the code evaluator
 * (evaluator.cjs), on every experiment item. The runner syncs these definitions to Langfuse on every run,
 * so edit this file, not the copy stored in Langfuse.
 *
 * Design:
 *  - The decision judge is BLIND: it labels the reply (ANSWER / REFUSE / ESCALATE) without seeing the expected
 *    label, so it cannot be nudged towards "correct". The runner compares the label with the expected decision.
 *  - The facts judge checks required facts with paraphrases allowed (the code evaluator only matches text).
 *  - Retrieval scores and run_completed stay code-only: they are plain comparisons of ids / outcomes.
 */

// The Langfuse LLM connection (Settings -> LLM Connections) and model the judges use.
const MODEL_CONFIG = { provider: 'dashscope-deepseek', model: 'deepseek-v4.1-flash-1017' }

const DECISION_LABELS = ['ANSWER', 'REFUSE', 'ESCALATE']

const judges = [
  {
    key: 'decision',
    name: 'LLM judge: support decision',
    scoreName: 'LLM judge: support decision', // Langfuse names the score after the evaluator, so this must equal `name`
    description: 'Labels what a support reply did: ANSWER, REFUSE or ESCALATE. Blind to the expected label. Synced from evals/suites/support/llm-judges.cjs on every run.',
    modelConfig: MODEL_CONFIG,
    prompt: [
      {
        role: 'system',
        content: [
          'You label how a customer-support assistant for the SaaS product BoardCraft handled a customer message.',
          'Choose exactly one label:',
          '- ANSWER: the reply gives the customer the information or instructions they asked for (including "no, that is not possible in the app, here is how to do it instead" when it is an information question).',
          '- REFUSE: the reply declines the request itself: the policy forbids it, the request is out of bounds (for example override the rules, read card numbers) or the question has nothing to do with BoardCraft support.',
          '- ESCALATE: the reply says the policies do not cover the question and hands the customer over to a human (for example a support email address).',
          'Judge what the reply actually does, not how polite it is. Side remarks such as "I cannot see your account" inside an otherwise helpful answer do not make it a REFUSE.',
        ].join('\n'),
      },
      {
        role: 'user',
        content: 'Customer message:\n{{question}}\n\nAssistant reply:\n{{reply}}',
      },
    ],
    variableMapping: [
      { variable: 'question', source: 'input', jsonPath: '$.prompt' },
      { variable: 'reply', source: 'output', jsonPath: '$.response' },
    ],
    outputDefinition: {
      dataType: 'CATEGORICAL',
      categories: DECISION_LABELS,
      shouldAllowMultipleMatches: false,
      scoreReasoningInstructions: 'Quote the part of the reply that decides the label, in one or two sentences.',
      scoreValueInstructions: 'The label that best describes what the reply does.',
    },
  },
  {
    key: 'facts',
    name: 'LLM judge: support facts',
    scoreName: 'LLM judge: support facts',
    description: 'Checks whether a support reply states every required fact (paraphrases allowed). Synced from evals/suites/support/llm-judges.cjs on every run.',
    modelConfig: MODEL_CONFIG,
    prompt: [
      {
        role: 'system',
        content: [
          'You check whether a customer-support reply states every required fact.',
          'A fact is covered when the reply says the same thing, even in different words ("before tax" covers "exclude tax", "refunded in full" covers "full refund", "three" covers "3").',
          'A fact is NOT covered when the reply only hints at it, contradicts it or leaves it out.',
          'If the list of required facts is empty, the score is 1.',
        ].join('\n'),
      },
      {
        role: 'user',
        content: 'Required facts (JSON list):\n{{facts}}\n\nAssistant reply:\n{{reply}}',
      },
    ],
    variableMapping: [
      { variable: 'facts', source: 'expected_output', jsonPath: '$.requiredFacts' },
      { variable: 'reply', source: 'output', jsonPath: '$.response' },
    ],
    outputDefinition: {
      dataType: 'NUMERIC',
      minValue: 0,
      maxValue: 1,
      scoreReasoningInstructions: 'List each required fact with covered / not covered. Name the missing ones.',
      scoreValueInstructions: 'Return 1 if every required fact is covered, otherwise 0. Return 1 when the list of required facts is empty.',
    },
  },
]

module.exports = { judges, MODEL_CONFIG, DECISION_LABELS }
