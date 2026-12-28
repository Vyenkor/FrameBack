import assert from 'node:assert/strict'
import { settle } from './support.mjs'

// Sample real WebView frames. The long run uses the live TCP history, so
// grouping, selection, sticky headers and the last row participate in layout.
export async function measureFolds(page) {
  const measurements = {}
  for (const selector of ['#logPanel .foldBtn','#toggleRail','#linkCard .foldBtn','#request .foldBtn']) {
    for (const action of ['collapse','expand']) {
      await settle(page)
      const result = await page.evaluate(async selector => {
        const button = document.querySelector(selector)
        const frame = () => new Promise(requestAnimationFrame)
        const times = [await frame()]
        const positions = []
        button.click()
        do {
          times.push(await frame())
          const center = el => { const r = el.getBoundingClientRect(); return r.left + r.width / 2 }
          positions.push(center(document.querySelector('.session svg')),center(document.querySelector('#options')))
        } while (times.at(-1) - times[0] < 240)
        const gaps = times.slice(1).map((t,i) => t - times[i]).sort((a,b) => a-b)
        return { frames:gaps.length, maxMs:Math.round(gaps.at(-1)), p95Ms:Math.round(gaps[Math.floor(gaps.length*.95)]),
          maxCenter:Math.max(...positions), expanded:button.ariaExpanded }
      },selector)
      assert.equal(result.expanded,String(action==='expand'))
      assert.ok(result.maxCenter <= 32, 'session or settings icon jumped toward the center of the wide sidebar')
      measurements[selector+' '+action] = result
    }
  }
  await settle(page)
  return measurements
}
