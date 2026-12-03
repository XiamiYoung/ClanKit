// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest'
import { forceCenter, forceLink, forceManyBody, forceSimulation } from 'd3-force-3d'
import {
  createContainmentForce, hubIds, LABEL_MAX_CHARS, NODE_FALLBACK, NODE_PLACEHOLDER,
  initialCameraDistance, labelText, nodeRadius, resolveNodeColor,
} from '../graph3d'

describe('graph3d hubs', () => {
  const nodes = degrees => degrees.map((degree, index) => ({ id: 'n' + index, degree }))

  it('marks only the best connected nodes as hubs', () => {
    expect(hubIds(nodes([40, 30, ...Array(23).fill(6)]))).toEqual(new Set(['n0', 'n1']))
    expect(hubIds(nodes([4, 3, 2, 1]))).toEqual(new Set())
  })
})

describe('graph3d containment force', () => {
  function runLayout(withContainment, groups) {
    const nodes = groups.flatMap((size, group) => Array.from({ length: size }, (_, i) => ({ id: `${group}-${i}`, group })))
    const links = groups.flatMap((size, group) => Array.from({ length: Math.max(0, size - 1) }, (_, i) => ({ source: `${group}-${i}`, target: `${group}-${i + 1}` })))
    const simulation = forceSimulation([], 3)
      .force('link', forceLink().id(node => node.id).distance(70))
      .force('charge', forceManyBody().strength(-120))
      .force('center', forceCenter())
      .stop()
    if (withContainment) simulation.force('contain', createContainmentForce())
    // Match three-forcegraph: register before graphData, then initialize dimensions,
    // nodes, and real links before warmup and cooldown ticks.
    simulation.numDimensions(3).nodes(nodes)
    simulation.force('link').links(links)
    simulation.alpha(1).tick(240)
    return { nodes, links }
  }

  it.each([[[12, 4, 1, 1]], [[2, 2, 2, 2]], [[1, 1, 1, 1, 1, 1]]])(
    'keeps disconnected groups compact after simulation: %s', (groups) => {
      const baseline = runLayout(false, groups)
      const compact = runLayout(true, groups)
      const radius = nodes => Math.max(...nodes.map(node => Math.hypot(node.x, node.y, node.z)))
      expect(radius(compact.nodes)).toBeLessThan(radius(baseline.nodes) * 0.8)
      expect(compact.links).toHaveLength(groups.reduce((sum, size) => sum + Math.max(0, size - 1), 0))
      for (const link of compact.links) {
        expect(Math.hypot(link.source.x - link.target.x, link.source.y - link.target.y, link.source.z - link.target.z)).toBeLessThan(140)
      }
    }
  )

  it('reinitializes on graph replacement and does not alter positions or fixed coordinates', () => {
    const force = createContainmentForce()
    const old = { x: 100, y: 0, z: 0, vx: 0, vy: 0, vz: 0 }
    const current = { x: 80, y: 0, z: 0, vx: 0, vy: 0, vz: 0, fx: 80 }
    force.initialize([old])
    force.initialize([current])
    force(1)
    expect(old.vx).toBe(0)
    expect(current).toMatchObject({ x: 80, fx: 80, vx: -2 })
  })
})

describe('graph3d helpers', () => {
  it('maps degree to a radius, with documents larger than placeholders and growth capped', () => {
    expect(nodeRadius({ kind: 'doc', degree: 0 })).toBe(4.5)
    expect(nodeRadius({ kind: 'doc', degree: 4 })).toBe(6.5)
    expect(nodeRadius({ kind: 'unresolved', degree: 4 })).toBe(4.2)
    expect(nodeRadius({ kind: 'doc' })).toBe(4.5)
    expect(nodeRadius({ kind: 'doc', degree: 10000 })).toBe(10.5)
  })

  it('resolves node colours from group colours with fallbacks', () => {
    const colors = { notes: '#112233' }
    expect(resolveNodeColor({ kind: 'doc', group: 'notes' }, colors)).toBe('#112233')
    expect(resolveNodeColor({ kind: 'doc', group: 'other' }, colors)).toBe(NODE_FALLBACK)
    expect(resolveNodeColor({ kind: 'doc', group: 'notes' })).toBe(NODE_FALLBACK)
    expect(resolveNodeColor({ kind: 'unresolved', group: 'notes' }, colors)).toBe(NODE_PLACEHOLDER)
  })

  it('builds label text from title, name or id and truncates by code point', () => {
    expect(labelText({ id: 'a', title: 'Title', name: 'Name' })).toBe('Title')
    expect(labelText({ id: 'a', name: 'Name' })).toBe('Name')
    expect(labelText({ id: 'a' })).toBe('a')
    const long = '知'.repeat(60)
    const text = labelText({ id: 'a', title: long })
    expect(Array.from(text)).toHaveLength(LABEL_MAX_CHARS - 2)
    expect(text.endsWith('…')).toBe(true)
  })

  it('derives camera distances', () => {
    expect(initialCameraDistance(0)).toBeCloseTo(128)
    expect(initialCameraDistance(1000)).toBeCloseTo(470)
    expect(initialCameraDistance(1e9)).toBe(1200)
  })
})

describe('3D graph dependencies', () => {
  it('resolves 3d-force-graph and three-spritetext under the Vite config without building WebGL', async () => {
    const forceGraph = await import('3d-force-graph')
    const spriteText = await import('three-spritetext')
    expect(typeof forceGraph.default).toBe('function')
    expect(typeof spriteText.default).toBe('function')
  })
})
