// SPDX-FileCopyrightText: 2026 Latere AI
// SPDX-License-Identifier: AGPL-3.0-or-later

// Browser regression for an admin adding credits to their own wallet.
//
// The admin people table and the header are fed by different endpoints, so
// this test requires both surfaces to show the completed top-up without a
// reload.
import { chooseFromMenu, fail, json, noContent, start, waitUntil } from './harness.mjs'

const EMAIL = 'admin@example.com'
let wallet = 20_000_000
// What the policy card actually wrote, so the test can check the request
// rather than the button's label.
let savedPolicy = null
let revoked = 0
let refused = false

const routes = [
  ['/me', () => ({ authenticated: true, principal: 'admin', email: EMAIL, tier: 'admin', credits: { wallet, start_reserve: 5_000_000 } })],
  ['GET /admin/access', () => [{ email: EMAIL, tier: 'admin', bound: true, wallet }]],
  [
    `POST /admin/access/${encodeURIComponent(EMAIL)}/credits`,
    ({ body }) => {
      // The first grant is refused, so the sheet has something to say.
      if (!refused) {
        refused = true
        return json({ error: 'unavailable' }, 503)
      }
      wallet += body.amount
      return { email: EMAIL, wallet }
    },
  ],
  ['GET /admin/settings', { start_reserve: 5_000_000, overdraft_cap: 20_000_000, rates: { models: [] } }],
  [
    `DELETE /admin/access/${encodeURIComponent(EMAIL)}`,
    () => {
      revoked++
      return noContent()
    },
  ],
  // A PUT or a POST: whichever is sent, its body is what was written.
  [
    '/admin/settings',
    ({ body }) => {
      savedPolicy = body
      return { ...savedPolicy, updated_by: EMAIL }
    },
  ],
]

const h = await start()
try {
  const page = await h.page({ routes })
  await page.open('/console')
  await page.waitForSelector('.member-row')
  const before = await page.$eval('.quota-pill', (el) => el.textContent.trim())
  if (before !== '$20.00') fail(`header started at ${JSON.stringify(before)}, want "$20.00"`)

  await chooseFromMenu(page, '[data-test="person-menu"]', '[data-test="add-credits"]')
  await page.waitForSelector('[role="dialog"][aria-modal="true"]')
  await page.evaluate(() => [...document.querySelectorAll('[role="dialog"][aria-modal="true"] .btn')].find((button) => /^add credits$/i.test(button.textContent.trim()))?.click())

  // A refused grant stays in the sheet, to be sent again.
  await page.waitForSelector('[role="dialog"] [role="alert"]')
  await page.click('[data-test="topup-confirm"]')

  // First prove the top-up finished and the admin table received its refresh.
  await page.waitForFunction(() => [...document.querySelectorAll('.member-row')].some((row) => row.textContent.includes('$30.00')))
  // The same completed action must refresh the header without a reload.
  await page.waitForFunction(() => document.querySelector('.quota-pill')?.textContent.trim() === '$30.00')

  // A policy row's save writes the whole policy, so editing only the reserve
  // still sends the floor.
  await page.click('[data-test="policy-reserve"]')
  await page.waitForFunction(() => document.activeElement?.id === 'start-reserve')
  await page.$eval('#start-reserve', (el) => el.select())
  await page.keyboard.type('7')
  await page.keyboard.press('Enter')
  await waitUntil(() => savedPolicy, { what: 'the policy save to be sent' }).catch(() => {})
  if (!savedPolicy) fail('editing the start reserve sent nothing')
  else {
    if (savedPolicy.start_reserve !== 7_000_000) fail(`Save sent start_reserve ${savedPolicy.start_reserve}, want the edited 7_000_000`)
    if (savedPolicy.overdraft_cap !== 20_000_000) fail(`Save dropped the overdraft floor (sent ${savedPolicy.overdraft_cap})`)
  }
  await page.waitForSelector('[role="dialog"]', { hidden: true })

  // Revoke asks first: opening it sends nothing, and canceling leaves access alone.
  await chooseFromMenu(page, '[data-test="person-menu"]', '[data-test="revoke"]')
  await page.waitForSelector('[data-test="revoke-confirm"]')
  if (revoked) fail('opening revoke already sent it')
  await page.evaluate(() => [...document.querySelectorAll('[role="dialog"] .btn')].find((button) => /^cancel$/i.test(button.textContent.trim()))?.click())
  if (revoked) fail('canceling the revoke confirmation still revoked')

  h.ok('an admin self-top-up refreshes the header balance, and a policy row saves the whole policy')
} catch (e) {
  fail(e)
} finally {
  await h.close()
}
