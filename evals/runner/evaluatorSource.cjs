/**
 * Turn a suite's evaluator.cjs into the single self-contained script that Langfuse stores.
 *
 * Why this is needed: Langfuse runs evaluator code inside the Lambda container, which cannot
 * read files from this repository. So we "bundle" evaluator.cjs and everything it requires into
 * one string of JavaScript that defines a global evaluate(ctx) function.
 */
const path = require('path')
const { buildSync } = require('esbuild')

const MAX_SOURCE_BYTES = 256 * 1024 // Langfuse limit for evaluator source

function buildEvaluatorSource(evaluatorPath) {
  const result = buildSync({
    // A tiny entry file that just re-exports evaluate() from the suite's evaluator.
    stdin: {
      contents: `module.exports = { evaluate: require('./${path.basename(evaluatorPath)}').evaluate }`,
      resolveDir: path.dirname(evaluatorPath),
      sourcefile: 'suite-evaluator-entry.cjs',
      loader: 'js',
    },
    bundle: true,
    platform: 'node',
    format: 'iife',
    globalName: 'SuiteEvaluator',
    write: false,
    // Node built-ins (crypto, path...) are not bundled; load them from the Lambda's own Node.
    banner: { js: "var require = (name) => process.getBuiltinModule(name.replace(/^node:/, ''));" },
    legalComments: 'inline',
  })
  // Langfuse looks for a top-level function named evaluate(ctx).
  const source = result.outputFiles[0].text + '\nfunction evaluate(ctx) { return SuiteEvaluator.evaluate(ctx); }\n'
  if (Buffer.byteLength(source) > MAX_SOURCE_BYTES) throw new Error('Evaluator exceeds the Langfuse source size limit')
  return source
}

module.exports = { buildEvaluatorSource }
