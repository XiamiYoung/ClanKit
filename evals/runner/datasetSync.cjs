/**
 * Upload a suite's dataset.json to Langfuse as a Dataset.
 *
 * The local file is the source of truth. Item ids are derived from "<dataset name>:<item id>",
 * so running this again updates the same items instead of creating duplicates.
 */
const crypto = require('crypto')
const { isDeepStrictEqual } = require('util')

const hash = value => crypto.createHash('sha256').update(value).digest('hex')

/**
 * The Langfuse dataset item id. By default a hash of "<dataset>:<item>" (stable, but Langfuse lists items in id
 * order, so they look shuffled). A dataset with "readableIds": true uses "<dataset>-<item>" so q01, q02, ... sort
 * in order. Pick it when you create a dataset: changing it later creates duplicate items under the new ids.
 */
function itemIdFor(dataset, item) {
  return dataset.readableIds === true ? `${dataset.name}-${item.id}` : hash(`${dataset.name}:${item.id}`)
}

async function syncDataset(client, dataset) {
  // Create the dataset if Langfuse does not know it yet.
  try {
    await client.dataset.get(dataset.name)
  } catch (error) {
    if (error.statusCode !== 404) throw error // a different failure must not be swallowed
    await client.api.datasets.create({
      name: dataset.name,
      description: dataset.description,
      metadata: { version: dataset.version },
    })
  }

  // Upsert every item. We keep the item id inside `input` so the worker knows which one it is.
  for (const item of dataset.items) {
    await client.dataset.createItem({
      id: itemIdFor(dataset, item),
      datasetName: dataset.name,
      input: { itemId: item.id, ...item.input },
      expectedOutput: item.expectedOutput,
      metadata: { itemId: item.id, version: dataset.version, ...(item.metadata || {}) },
    })
  }

  // Read it back and make sure Langfuse really holds exactly what the file says.
  const remote = await client.dataset.get(dataset.name, { version: new Date().toISOString() })
  if (remote.items.length !== dataset.items.length) {
    throw new Error(
      `Langfuse dataset "${dataset.name}" has ${remote.items.length} items but dataset.json has ${dataset.items.length}. ` +
      'If you removed or renamed items, change the dataset "name" (for example ...-v2) instead of editing it in place.',
    )
  }
  for (const item of dataset.items) {
    const stored = remote.items.find(candidate => candidate.input?.itemId === item.id)
    const sameInput = isDeepStrictEqual(stored?.input, { itemId: item.id, ...item.input })
    if (!stored || !sameInput || !isDeepStrictEqual(stored.expectedOutput, item.expectedOutput)) {
      throw new Error(`Langfuse dataset item "${item.id}" does not match dataset.json`)
    }
  }
  return remote
}

module.exports = { syncDataset, itemIdFor }
