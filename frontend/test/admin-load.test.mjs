// SPDX-FileCopyrightText: 2026 Latere AI
// SPDX-License-Identifier: AGPL-3.0-or-later

// A browser test for an admin console whose reads fail.
//
// A list that could not be read is not an empty one, and a policy that did not
// arrive says so: each offers to try again.
import { fail, json, start } from './harness.mjs'

let up = false
const down = () => json({ error: 'unavailable' }, 503)
const routes = [
  ['/me', { authenticated: true, principal: 'admin', email: 'admin@example.com', tier: 'admin', credits: { wallet: 0, start_reserve: 5_000_000 } }],
  ['/me/profile', {}],
  [/^\/(projects|public|shared)$/, []],
  ['/admin/access', () => (up ? [{ email: 'admin@example.com', tier: 'admin', bound: true, wallet: 0 }] : down())],
  ['/admin/settings', () => (up ? { start_reserve: 5_000_000, overdraft_cap: 20_000_000, rates: { models: [] } } : down())],
  ['/admin/solvency', () => (up ? { outstanding_micro: 0 } : down())],
]

const h = await start()
try {
  const page = await h.page({ routes })
  await page.open('/console')
  await page.waitForFunction(() => document.querySelectorAll('[role="alert"] .btn').length === 2, { timeout: 5000 })
  up = true
  for (const b of await page.$$('[role="alert"] .btn')) await b.click()
  await page.waitForSelector('.member-row')
  await page.waitForSelector('[data-test="policy-reserve"]')
  h.ok('a console that could not be read says so and reads again')
} catch (e) {
  fail(e)
} finally {
  await h.close()
}
