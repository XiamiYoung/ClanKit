/**
 * Evaluator for the "hello" suite.
 *
 * Langfuse runs evaluate(ctx) inside its Lambda container after each experiment item finishes.
 * Rules for this file:
 *   - It must be self-contained: it cannot read files from this repo or the network.
 *     (Node built-ins such as `crypto` are fine.)
 *   - ctx.observation.input        the dataset item's input   (what the agent was asked)
 *     ctx.observation.output       what the worker recorded   (response, events, files, outcome)
 *     ctx.experiment.itemExpectedOutput  the expected answer from dataset.json
 *   - Return { scores: [{ name, value, dataType: 'NUMERIC', comment? }] }.
 *   - Every name in `scoreNames` below must be returned exactly once.
 */

// The runner waits for exactly these scores to appear in Langfuse.
const scoreNames = ['run_completed', 'file_correct', 'used_file_tool']

function evaluate(ctx) {
  const output = ctx.observation?.output
  const expected = ctx.experiment?.itemExpectedOutput
  if (!output || !expected) {
    // eval_valid=0 tells the runner the evidence is unusable, rather than silently scoring 0.
    return { scores: [{ name: 'eval_valid', value: 0, dataType: 'NUMERIC', comment: 'Missing output or expected output' }] }
  }

  // 1. Did the agent finish normally (no error, timeout or iteration limit)?
  const completed = output.outcome === 'completed'

  // 2. Does the file contain exactly the expected text?
  const actual = output.files?.[expected.file]
  const fileCorrect = typeof actual === 'string' && actual.trim() === expected.content

  // 3. Did the agent actually call the file tool? (a process check, not just an outcome check)
  const usedTool = (output.events || []).some(event => event.type === 'tool_call' && event.name === 'file_operation')

  return {
    scores: [
      { name: 'run_completed', value: completed ? 1 : 0, dataType: 'NUMERIC', comment: `outcome=${output.outcome}` },
      { name: 'file_correct', value: fileCorrect ? 1 : 0, dataType: 'NUMERIC', comment: `${expected.file} contained: ${JSON.stringify(actual)}` },
      { name: 'used_file_tool', value: usedTool ? 1 : 0, dataType: 'NUMERIC' },
    ],
  }
}

module.exports = { scoreNames, evaluate }
