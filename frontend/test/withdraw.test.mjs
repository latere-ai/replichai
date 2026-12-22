// SPDX-FileCopyrightText: 2026 Latere AI
// SPDX-License-Identifier: AGPL-3.0-or-later

// A browser test for the dialog that withdraws a publication.
//
// Escape has to leave the dialog, with nothing sent, the same as Cancel.
import { fail, start } from './harness.mjs'

const at = new Date(1_754_215_200_000).toISOString()
const project = { id: 'proj-1', owner: 'p', title: 'Walk This Beam', visibility: 'public', created_at: at, signed_off_at: at }

const routes = [
  ['/me', { authenticated: true, principal: 'p', email: 'p@example.com', tier: 'user', credits: { wallet: 10_000_000, start_reserve: 5_000_000 } }],
  ['/me/profile', {}],
  [/^\/projects\/[^/]+$/, { project, sessions: [], may_submit: true, role: 'owner' }],
  [/^\/projects\/[^/]+\/(papers|members)$/, []],
  [/^\/(projects|public|shared)$/, []],
]

const h = await start()
try {
  const page = await h.page({ routes })
  await page.open('/p/proj-1/people')
  await page.waitForSelector('[data-test="withdraw"], .publish-panel .btn')
  await page.click('[data-test="withdraw"], .publish-panel .btn')
  await page.waitForSelector('[role="dialog"]')
  await page.keyboard.press('Escape')
  await page.waitForSelector('[role="dialog"]', { hidden: true, timeout: 3000 }).catch(() => fail('Escape does not close the withdraw dialog'))
  if (page.calls.some((c) => /withdraw/.test(c))) fail('leaving the dialog sent the withdrawal')

  h.ok('the withdraw dialog closes on Escape')
} catch (e) {
  fail(e)
} finally {
  await h.close()
}
