// SPDX-FileCopyrightText: 2026 Latere AI
// SPDX-License-Identifier: AGPL-3.0-or-later

// A browser test for the New-project page.
//
// The page asks for one thing, the paper. The link is looked up without being
// asked to, Enter creates the project, and the name and collaborators wait
// under More options, which opens by itself when a name is the thing missing.
import { fail, json, start } from './harness.mjs'

let created = null
let lookups = 0

const routes = [
  ['/me', { authenticated: true, principal: 'p', email: 'p@example.com', tier: 'user', credits: { wallet: 10_000_000, start_reserve: 5_000_000 } }],
  ['/me/profile', {}],
  [
    'POST /resolve',
    () => {
      lookups++
      return { key: 'doi:10.1145/3544548.3580908', title: 'The Placebo Effect of Artificial Intelligence' }
    },
  ],
  [
    'POST /projects',
    ({ body }) => {
      created = body
      return json({ project_id: 'p1', papers: [] }, 201)
    },
  ],
  [/^\/(projects|public|shared)$/, []],
]

const h = await start()
try {
  const page = await h.page({ routes })
  await page.open('/new')
  await page.waitForSelector('[data-test="paper-link"]')

  const open = () => page.evaluate(() => document.querySelector('details.more').open)
  if (await open()) fail('the name and collaborators are showing before they were asked for')

  // Nothing to create: the page says so and shows where the name goes.
  await page.click('.submit-form button[type="submit"]')
  await page.waitForSelector('.submit-form [role="alert"]')
  if (!(await open())) fail('a missing name is reported while its field stays hidden')
  if (created) fail('an empty form was sent')

  // Leaving the field looks the link up, once.
  await page.type('[data-test="paper-link"]', 'doi.org/10.1145/3544548.3580908')
  await page.focus('.more input')
  await page.waitForFunction(() => /Placebo/.test(document.querySelector('.paper-preview')?.textContent || ''))
  await page.focus('[data-test="paper-link"]')
  await page.focus('.more input')
  if (lookups !== 1) fail(`the link was looked up ${lookups} times, want once`)

  await page.focus('[data-test="paper-link"]')
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => location.pathname === '/p/p1')
  if (created?.papers?.[0] !== 'doi.org/10.1145/3544548.3580908') fail(`Enter sent ${JSON.stringify(created)}`)

  h.ok('the new-project page looks a link up and creates from it')
} catch (e) {
  fail(e)
} finally {
  await h.close()
}
