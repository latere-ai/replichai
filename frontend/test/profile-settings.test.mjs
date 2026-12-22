// SPDX-FileCopyrightText: 2026 Latere AI
// SPDX-License-Identifier: AGPL-3.0-or-later

// A browser test for the researcher profile in Settings.
//
// A profile that could not be read offers nothing to save, so blanks can never
// be sent over what is stored. A row changes one field and sends the whole
// profile, as does the switch for the public page, which applies at once.
import { fail, json, start, waitUntil } from './harness.mjs'

let readable = false
let stored = { display_name: 'Ada Lovelace', institution: 'Analytical Engine Lab', handle: 'ada', public: true }
const sent = []

const routes = [
  ['/me', { authenticated: true, principal: 'p', email: 'p@example.com', tier: 'user', credits: { wallet: 10_000_000, start_reserve: 5_000_000 } }],
  ['GET /me/profile', () => (readable ? stored : json({ error: 'unavailable' }, 503))],
  [
    'PATCH /me/profile',
    ({ body }) => {
      sent.push(body)
      stored = { ...stored, ...body }
      return stored
    },
  ],
  [/^\/(projects|public|shared)$/, []],
]

const h = await start()
try {
  const page = await h.page({ routes })
  await page.open('/settings/profile')
  await page.waitForSelector('[role="alert"] .btn')
  if (await page.$('[data-test="profile-display_name"]')) fail('a profile that did not load is offered for editing')

  readable = true
  await page.click('[role="alert"] .btn')
  await page.waitForSelector('[data-test="profile-institution"]')

  await page.click('[data-test="profile-institution"]')
  await page.waitForFunction(() => document.activeElement?.dataset?.test === 'profile-input')
  await page.click('[data-test="profile-input"]', { count: 3 })
  await page.type('[data-test="profile-input"]', 'Somewhere Else')
  await page.keyboard.press('Enter')
  await page.waitForSelector('[role="dialog"]', { hidden: true })
  if (sent[0]?.institution !== 'Somewhere Else' || sent[0]?.display_name !== 'Ada Lovelace') fail(`the row sent ${JSON.stringify(sent[0])}, want the whole profile with one change`)

  await page.click('[role="switch"]')
  await waitUntil(() => sent.length === 2, { what: 'the switch to be saved' })
  if (sent[1]?.public !== false || sent[1]?.display_name !== 'Ada Lovelace') fail(`turning the page off sent ${JSON.stringify(sent[1])}`)
  if (await page.$('[role="dialog"]')) fail('a switch opened a dialog; it applies at once')

  h.ok('the profile is edited a row at a time')
} catch (e) {
  fail(e)
} finally {
  await h.close()
}
