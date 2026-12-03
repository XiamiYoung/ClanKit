/*
 * SPDX-License-Identifier: LGPL-3.0-only
 *
 * This file is a JavaScript port of src/edge_tts/drm.py from rany2/edge-tts
 * (https://github.com/rany2/edge-tts), Copyright (c) rany <rany@riseup.net>,
 * ported to JavaScript for ClanKit in 2026. Unlike the rest of this repository,
 * it is licensed under the GNU Lesser General Public License v3.0; see
 * public/licenses/LGPL-3.0.txt and public/licenses/GPL-3.0.txt.
 */

/**
 * Version 2 of the Sec-MS-GEC token the Edge Read Aloud service requires:
 * "<16 hex CS64>-<64 hex digest>". Ported from rany2/edge-tts (drm.py).
 * The digest is SHA-256 with its own starting state and first block, so
 * Node's built-in hash cannot produce it.
 */

const INITIAL = [0x6A09E667, 0xBB67AE85, 0x3C6EF372, 0xA54FF53A, 0x510E527F, 0x9B05688C, 0x1F83D9AB, 0x5BE0CD19]
const SEED_STATE = [0xFD9FBEA2, 0x91243CE7, 0xBE499094, 0xCD2E1E0A, 0x6C006F49, 0x04BD35AB, 0xFEB0A7E4, 0x03EFFBD2]
const SEED_SCHEDULE = [
  0xEB24BF9E, 0x1558691F, 0xA0C09EE2, 0x0CFA32BA, 0xA622EE8C, 0xD1DD9491, 0xC0DD25A0,
  0xF9E70AB6, 0xF0C31573, 0x7058CE4E, 0x7188E606, 0x00E5AB33, 0xD258B060, 0x72766564,
]
const ROUND = [
  0x428A2F98, 0x71374491, 0xB5C0FBCF, 0xE9B5DBA5, 0x3956C25B, 0x59F111F1, 0x923F82A4, 0xAB1C5ED5,
  0xD807AA98, 0x12835B01, 0x243185BE, 0x550C7DC3, 0x72BE5D74, 0x80DEB1FE, 0x9BDC06A7, 0xC19BF174,
  0xE49B69C1, 0xEFBE4786, 0x0FC19DC6, 0x240CA1CC, 0x2DE92C6F, 0x4A7484AA, 0x5CB0A9DC, 0x76F988DA,
  0x983E5152, 0xA831C66D, 0xB00327C8, 0xBF597FC7, 0xC6E00BF3, 0xD5A79147, 0x06CA6351, 0x14292967,
  0x27B70A85, 0x2E1B2138, 0x4D2C6DFC, 0x53380D13, 0x650A7354, 0x766A0ABB, 0x81C2C92E, 0x92722C85,
  0xA2BFE8A1, 0xA81A664B, 0xC24B8B70, 0xC76C51A3, 0xD192E819, 0xD6990624, 0xF40E3585, 0x106AA070,
  0x19A4C116, 0x1E376C08, 0x2748774C, 0x34B0BCB5, 0x391C0CB3, 0x4ED8AA4A, 0x5B9CCA4F, 0x682E6FF3,
  0x748F82EE, 0x78A5636F, 0x84C87814, 0x8CC70208, 0x90BEFFFA, 0xA4506CEB, 0xBEF9A3F7, 0xC67178F2,
]
const ADJUSTMENT = 0xC9DC06A7
// The seeded first block resumes at round 14, where one constant differs.
const SEED_ROUND = ROUND.map((value, index) => (index === 14 ? ADJUSTMENT : value))
const SIGMA0_ADJUSTMENT = 0x059C0B80
const SIGMA1_ADJUSTMENT = 0x000B92C0

const CS64 = [
  [0xE82E91B1, 0xB32700D0], [0x44DE24C6, 0x88DFF51D], [0x3BEB65BC, 0x29514038], [0xC89C5933, 0xB328CBDF],
  [0x8D1EC211, 0xD405B4D5], [0x314EF5D5, 0x26E55F3C], [0xE92491B1, 0x607801C6], [0xF0A5B9D5, 0x82B2C1FB],
  [0x06064CF3, 0xFA51A3DA], [0xDA79FA60, 0x207CC464], [0xBED20560, 0x3C3C74F3], [0x89F9C9F8, 0xD2D14B61],
  [0x35FA38C6, 0xBB04A2C1], [0xCB49E3C6, 0xC5626167],
]
const CS64_FACTOR = 0x82893933
const CS64_ADJUSTMENT0 = 0xF2F90B1A
const CS64_ADJUSTMENT1 = 0x0B1A0000

const add = (...values) => values.reduce((sum, value) => (sum + value) >>> 0, 0)
const mul = (a, b) => Math.imul(a, b) >>> 0
const rotr = (x, n) => ((x >>> n) | (x << (32 - n))) >>> 0
const rol16 = x => rotr(x, 16)
const sigma0 = x => (rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3)) >>> 0
const sigma1 = x => (rotr(x, 17) ^ rotr(x, 19) ^ (x >>> 10)) >>> 0

function expand(words, first) {
  for (let i = first; i < 64; i++) words.push(add(sigma1(words[i - 2]), words[i - 7], sigma0(words[i - 15]), words[i - 16]))
}

function compress(start, state, words, firstRound, constants) {
  let [a, b, c, d, e, f, g, h] = state
  for (let i = firstRound; i < 64; i++) {
    const t1 = add(h, rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25), g ^ (e & (f ^ g)), constants[i], words[i])
    const t2 = add(rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22), (a & b) | (c & (a | b)))
    ;[a, b, c, d, e, f, g, h] = [add(t1, t2), a, b, c, add(d, t1), e, f, g]
  }
  return [a, b, c, d, e, f, g, h].map((value, i) => add(start[i], value))
}

function seededState(salt) {
  const words = [...new Array(14).fill(0), salt.readUIntBE(0, 3), salt.readUInt32BE(3)]
  for (let i = 16; i < 30; i++) {
    let value = add(SEED_SCHEDULE[i - 16], i === 16 ? sigma1(words[i - 2]) ^ SIGMA1_ADJUSTMENT : sigma1(words[i - 2]))
    if (i - 7 >= 14) value = add(value, words[i - 7])
    if (i - 15 >= 14) value = add(value, i === 29 ? sigma0(words[i - 15]) ^ SIGMA0_ADJUSTMENT : sigma0(words[i - 15]))
    words.push(value)
  }
  words.push(add(sigma1(words[28]), words[23], sigma0(words[15]), words[14], ADJUSTMENT - ROUND[14]))
  expand(words, 31)
  return compress(INITIAL, SEED_STATE, words, 14, SEED_ROUND)
}

function digestOf(data) {
  const length = 57 + data.length
  const tail = Buffer.alloc(8)
  tail.writeBigUInt64BE(BigInt(length * 8))
  const padded = Buffer.concat([data.subarray(7), Buffer.from([0x80]), Buffer.alloc((((55 - length) % 64) + 64) % 64), tail])
  let state = seededState(data.subarray(0, 7))
  for (let offset = 0; offset < padded.length; offset += 64) {
    const words = Array.from({ length: 16 }, (_, i) => padded.readUInt32BE(offset + i * 4))
    expand(words, 16)
    state = compress(state, state, words, 0, ROUND)
  }
  const digest = Buffer.alloc(32)
  state.forEach((value, i) => digest.writeUInt32BE(value, i * 4))
  return digest
}

function cs64Of(data, digest) {
  const keyA = (digest.readUInt32LE(0) | 1) >>> 0
  const keyB = (digest.readUInt32LE(4) | 1) >>> 0
  const factors = [mul(keyA, CS64_FACTOR), mul(keyB, CS64_FACTOR)]
  const terms = CS64.map(([coefficient], i) => mul(coefficient, factors[i % 2]))
  const offsets = CS64.map(([, offset]) => offset)
  const source = Buffer.concat([Buffer.from([0]), data])
  const padded = Buffer.concat([source, Buffer.alloc((8 - (source.length % 8)) % 8)])
  for (let i = 0; i < padded.length / 4; i++) {
    const word = padded.readUInt32LE(i * 4)
    let term = mul(word, i % 2 === 0 ? keyA : keyB)
    let offset = mul(rol16(word), i % 2 === 0 ? 0xEF0569FB : 0xC31713DB)
    if (i === 0) {
      term = add(term, mul(CS64_ADJUSTMENT0, factors[0]))
      offset = add(offset, CS64_ADJUSTMENT1)
    }
    terms.push(term)
    offsets.push(offset)
  }
  let swapSum = 0, swapLast = 0, state = 0, sum = 0
  for (let i = 0; i < terms.length; i += 2) {
    const x = terms[i], y = terms[i + 1]
    let q = mul(rol16(add(offsets[i], x)), 0x76F50F34)
    swapSum = add(swapSum, mul(rol16(q), 0xC3EFEA97), q)
    q = mul(rol16(add(offsets[i + 1], y)), 0x1881CE3C)
    swapLast = add(mul(rol16(q), 0x35BD1EC9), q)
    swapSum = add(swapSum, swapLast)

    state = add(mul(state, keyA), x)
    for (const factor of [0xCF98B111, 0x87085B9F, 0x12CEB96D, 0x257E1D83]) state = mul(rol16(state), factor)
    sum = add(sum, state)
    let t = add(mul(state, keyB), y)
    for (const factor of [0xA27416F5, 0xD38396FF, 0x7C932B89]) t = mul(rol16(t), factor)
    state = mul(rol16(t), 0xBFA49F69)
    sum = add(sum, state)
  }
  const result = Buffer.alloc(8)
  result.writeUInt32LE((swapLast ^ state) >>> 0, 0)
  result.writeUInt32LE((swapSum ^ sum) >>> 0, 4)
  return result
}

/** Token for an already formatted "<ticks><client token>" string. */
function signSecMsGec(text) {
  const data = Buffer.from(text, 'ascii')
  const digest = digestOf(data)
  return `${cs64Of(data, digest).toString('hex')}-${digest.toString('hex')}`.toUpperCase()
}

module.exports = { signSecMsGec }
