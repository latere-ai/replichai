// SPDX-FileCopyrightText: 2026 Latere AI
// SPDX-License-Identifier: AGPL-3.0-or-later

// A browser test for the project's sheets: adding a paper and inviting a
// collaborator.
//
// The page holds no open form. Each change is a sheet that opens on its field,
// sends on Enter, and keeps a refusal inside it with what was typed.
import { fail, json, start } from './harness.mjs'

const at = new Date(1_754_215_200_000).toISOString()
const project = { id: 'proj-1', owner: 'p', title: 'Walk This Beam', visibility: 'private', created_at: at }

let refuse = true
let added = null
let invited = null

const routes = [
  ['/me', { authenticated: true, principal: 'p', email: 'p@example.com', tier: 'user', credits: { wallet: 10_000_000, start_reserve: 5_000_000 } }],
  ['/me/profile', {}],
  [
    'POST /projects/proj-1/papers',
    ({ body }) => {
      if (refuse) return json({ error: 'unresolvable' }, 400)
      added = body
      return json({}, 201)
    },
  ],
  [
    'POST /projects/proj-1/members',
    ({ body }) => {
      invited = body
      return json({}, 201)
    },
  ],
  [/^\/projects\/[^/]+$/, { project, sessions: [], may_submit: true, role: 'owner' }],
  [/^\/projects\/[^/]+\/papers$/, []],
  [/^\/projects\/[^/]+\/members$/, []],
  [/^\/(projects|public|shared)$/, []],
]

const h = await start()
try {
  const page = await h.page({ routes })
  await page.open('/p/proj-1')
  await page.waitForSelector('[data-test="add-paper"]')
  if (await page.$('.detail-grid input')) fail('the project holds an open form')

  const focused = () => page.evaluate(() => document.activeElement?.dataset?.test ?? '')
  await page.click('[data-test="add-paper"]')
  await page.waitForFunction(() => document.activeElement?.dataset?.test === 'add-paper-input').catch(async () => fail(`the sheet opened with focus on ${JSON.stringify(await focused())}`))
  await page.type('[data-test="add-paper-input"]', 'not a paper')
  await page.keyboard.press('Enter')
  await page.waitForSelector('[role="dialog"] [role="alert"]')
  const kept = await page.$eval('[data-test="add-paper-input"]', (e) => e.value)
  if (kept !== 'not a paper') fail(`a refusal left the field reading ${JSON.stringify(kept)}`)

  refuse = false
  await page.keyboard.press('Enter')
  await page.waitForSelector('[role="dialog"]', { hidden: true })
  if (!JSON.stringify(added).includes('not a paper')) fail(`the add sent ${JSON.stringify(added)}`)

  await page.open('/p/proj-1/people')
  await page.waitForSelector('[data-test="invite"]')
  await page.click('[data-test="invite"]')
  await page.waitForFunction(() => document.activeElement?.dataset?.test === 'invite-email')
  await page.type('[data-test="invite-email"]', 'colleague@example.org')
  await page.keyboard.press('Enter')
  await page.waitForSelector('[role="dialog"]', { hidden: true })
  if (!JSON.stringify(invited).includes('colleague@example.org')) fail(`the invite sent ${JSON.stringify(invited)}`)

  h.ok('a paper and a collaborator are added from sheets')
} catch (e) {
  fail(e)
} finally {
  await h.close()
}
