import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { redact, findResidue } = require('../tools/redact.cjs')

// Every sample below is invented. Never put real account data in a test.
const SAMPLES = {
  accountId: ['Deploy to account 123456789012 now', 'Deploy to account <ACCOUNT_ID> now'],
  arn: ['role arn:aws:iam::123456789012:role/demo-deploy ok', 'role <ARN> ok'],
  accessKey: ['key AKIAABCDEFGHIJKLMNOP end', 'key <AWS_ACCESS_KEY_ID> end'],
  email: ['mail jane.doe+x@example.org please', 'mail <EMAIL> please'],
  sshUrl: ['clone git@github.com:acme-user/demo-repo.git first', 'clone <GIT_SSH_URL> first'],
  githubUser: ['see https://github.com/acme-user/demo-repo/pull/1', 'see https://github.com/<GITHUB_USER>/demo-repo/pull/1'],
  awsProfile: ['run aws s3 ls --profile demo-admin-profile', 'run aws s3 ls --profile <AWS_PROFILE>'],
  awsProfileYaml: ['config profile: demo-owner-aws-42 here', 'config profile: <AWS_PROFILE> here'],
  awsProfileEnv: ['export AWS_PROFILE=demo-admin-profile', 'export AWS_PROFILE=<AWS_PROFILE>'],
  bucket: ['bucket demo-assets-123456789012-eu', 'bucket demo-assets-<ACCOUNT_ID>-eu'],
  cognitoClient: ['Cognito client id: 1abcdefghijklmnopqrstuvwxy', 'Cognito client id: <CLIENT_ID>'],
  ipv4: ['server at 10.20.30.40 answers', 'server at <IP> answers'],
  homePath: ['file /home/someuser/work/a.md here', 'file /home/<USER>/work/a.md here'],
  windowsHome: [String.raw`file C:\Users\someuser\work here`, String.raw`file C:\Users\<USER>\work here`],
  secretAssign: ['set api_key = sk_live_abcdefghijklmnop12345', 'set api_key = <REDACTED>'],
}

describe('redact', () => {
  for (const [name, [input, expected]] of Object.entries(SAMPLES)) {
    it(`redacts ${name}`, () => {
      const { text, counts } = redact(input)
      expect(text).toBe(expected)
      expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBeGreaterThan(0)
    })
  }

  it('leaves ordinary prose, short numbers and plan names alone', () => {
    const prose = 'Pro costs $10 per month, 5 restore points, version 1.2.3, upload limit 10 MiB, 3 boards.'
    expect(redact(prose)).toEqual({ text: prose, counts: {} })
  })

  it('counts every replacement by pattern name', () => {
    const { counts } = redact('a@b.io c@d.io account 123456789012')
    expect(counts).toMatchObject({ email: 2, accountId: 1 })
  })
})

describe('findResidue', () => {
  it('is empty for clean text and for redacted text', () => {
    expect(findResidue('Nothing sensitive here.')).toEqual([])
    for (const [, [input]] of Object.entries(SAMPLES)) expect(findResidue(redact(input).text)).toEqual([])
  })

  it('does not flag long paths, urls or identifiers, only unbroken secret-like blobs', () => {
    const benign = 'see docs/architecture/dual-infrastructure-targets and docs.aws.example.com/AmazonS3/latest/userguide/PresignedUrlUploadObject and PADDLE_CUSTOMER_OWNERSHIP_ENFORCEMENT_ENABLED'
    expect(findResidue(benign)).toEqual([])
    expect(findResidue('secret blob ' + 'aB3xY9'.repeat(8)).map(item => item.name)).toContain('longToken')
  })

  it('reports suspicious leftovers by name', () => {
    expect(findResidue('contact jane@example.org').map(item => item.name)).toContain('email')
    expect(findResidue('-----BEGIN RSA PRIVATE KEY-----').map(item => item.name)).toContain('privateKey')
    expect(findResidue('arn:aws:s3:::demo').map(item => item.name)).toContain('arn')
  })
})
