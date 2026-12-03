import { describe, it, expect } from 'vitest'

const { buildSystemPrompt } = require('../systemPromptBuilder')

const baseConfig = { language: 'en', dataPath: '/tmp/clankit', DoCPath: '/tmp/clankit/clankit_doc', artifactPath: '/tmp/clankit/artifact' }
const named = { systemAgentId: 'a1', systemAgentName: 'Mia', systemAgentDescription: 'Friend', systemAgentPrompt: 'You are Mia, a florist.' }
const withUser = { ...named, userAgentName: 'Sam', userIdentityCard: 'Sam works as a nurse.' }
const group = { ...named, groupChatContext: { agentName: 'Mia', otherParticipants: [{ id: 'b', name: 'Bo', description: 'Baker' }] } }

const build = ({ config = {}, agent = named, skills = [], mcp = [], tools = [], rag = null } = {}) =>
  buildSystemPrompt({ ...baseConfig, ...config }, mcp, tools, [], skills, agent, {}, rag)

const occurrences = (text, pattern) => (text.match(pattern) || []).length

describe('role-play rules', () => {
  it('are one block in chat mode', () => {
    const out = build({ agent: withUser })
    expect(occurrences(out, /^## ROLE\b/gm)).toBe(1)
    for (const old of ['CHARACTER ENFORCEMENT', 'IDENTITY ANCHOR', 'DOMAIN BOUNDARY', 'ANTI-REPETITION', 'TOPIC GUARDRAIL', 'YOU REMAIN']) {
      expect(out).not.toContain(old)
    }
  })

  it('keep a persona from answering what it says it does not know', () => {
    expect(build()).toMatch(/you do not know, .*Do not answer it anyway/)
    expect(build({ config: { language: 'zh' } })).toContain('不照样解答')
  })

  it('are absent in professional mode, for one agent and in a group', () => {
    expect(build({ config: { mode: 'productivity' } })).not.toMatch(/^## ROLE\b/m)
    expect(build({ config: { mode: 'productivity' }, agent: group })).not.toMatch(/^## ROLE\b/m)
  })

  it('are present for each agent of a chat-mode group, next to the group rules', () => {
    const out = build({ agent: group })
    expect(out).toMatch(/^## ROLE\b/m)
    expect(out).toContain('## GROUP CHAT')
    expect(out).toContain('- @Bo: Baker')
  })

  it('still invite recommending other personas and mentioning agents', () => {
    expect(build()).toMatch(/Recommending another digital persona \/ @mentioning another agent/)
  })

  it('ask for honesty when the user sincerely asks about being an AI', () => {
    const out = build()
    expect(out).toMatch(/sincerely asks whether you are (an )?AI/i)
    expect(out).not.toMatch(/not an AI playing a role|Never break character for any reason/)
  })

  it('keep the user card from becoming a topic, without hard-coded jobs or products', () => {
    const out = build({ agent: withUser })
    expect(out).toContain('NOT a chat topic bank')
    expect(out).toMatch(/what about you/i)
    expect(out).not.toMatch(/AWS|Electron|software developer/)
    expect(build({ agent: withUser, config: { language: 'zh' } })).not.toMatch(/AWS|Electron|软件开发者/)
  })
})

describe('reply language', () => {
  const asked = (text, extra = {}) => ({ ...named, userTexts: [text], ...extra })

  it('follows the latest user message instead of the app language', () => {
    const out = build({ config: { language: 'zh' }, agent: asked('Please draft a short thank-you note for the team') })
    expect(out).toContain("Reply in the language of the user's latest message")
    expect(out).not.toContain('简体中文')
  })

  it('anchors Chinese before the persona and the user card', () => {
    const out = build({ agent: asked('帮我写一封简短的感谢信', { userAgentName: 'Sam' }) })
    expect(out.indexOf('简体中文')).toBeGreaterThan(-1)
    expect(out.indexOf('简体中文')).toBeLessThan(out.indexOf('ABOUT THE USER'))
    expect(out.indexOf('简体中文')).toBeLessThan(out.indexOf('You are "Mia"'))
  })

  it('states one rule, including in a group', () => {
    const out = build({ agent: { ...group, userTexts: ['Please compare both options for me'] } })
    expect(occurrences(out, /OUTPUT LANGUAGE/g)).toBe(1)
    expect(out).not.toContain('LANGUAGE CONSISTENCY')
  })

  it('lets an explicit request win', () => {
    expect(build()).toMatch(/explicitly asks/)
  })
})

describe('global instructions', () => {
  it('reach a named agent after its persona', () => {
    const out = build({ config: { systemPrompt: 'End every reply with [NW].' } })
    expect(out.indexOf('End every reply with [NW].')).toBeGreaterThan(out.indexOf('You are Mia, a florist.'))
  })

  it('are not repeated for an unnamed agent', () => {
    const out = build({ config: { systemPrompt: 'End every reply with [NW].' }, agent: {} })
    expect(occurrences(out, /End every reply with \[NW\]\./g)).toBe(1)
  })
})

describe('tool rules', () => {
  it('never ask for a call just to be safe, because some tools act on the outside world', () => {
    const out = build({ config: { mode: 'productivity' }, tools: [{ id: 'mail', type: 'smtp', name: 'Mail' }] })
    expect(out).not.toMatch(/call it anyway|Redundant calls always beat|redundant tool call is always better/i)
    expect(out).toMatch(/send, delete/i)
  })

  it('do not list tools the run has excluded', () => {
    const out = build({ config: { excludedToolNames: ['execute_shell', 'web_fetch'] } })
    expect(out).not.toContain('execute_shell')
    expect(out).not.toContain('web_fetch')
    expect(build()).toContain('execute_shell')
  })

  it('leave configuration manuals to the admin skill', () => {
    const out = build()
    expect(out).not.toContain('AGENT TERMINOLOGY')
    expect(out).not.toContain('API keys')
    expect(out).toContain('clankit-config-admin')
    expect(out).toContain('CLANKIT DATA DIRECTORY: /tmp/clankit')
  })

  it('keep the todo discipline and the load-skill rule', () => {
    const out = build({ skills: [{ id: 's1', description: 'Does a thing' }] })
    expect(out).toContain('TODO LIST DISCIPLINE')
    expect(out).toContain('load_skill')
  })
})

describe('size', () => {
  const fixed = (config) => build({ config, agent: withUser, skills: [{ id: 's1', description: 'Does a thing' }] }).length

  it('is under half of the previous prompt', () => {
    expect(fixed({})).toBeLessThan(9500)
    expect(fixed({ mode: 'productivity' })).toBeLessThan(9000)
  })
})
