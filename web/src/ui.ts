import { computed, nextTick, ref, watch } from 'vue'

export type Motion = 'auto' | 'reduce' | 'off'
export function preference(key: string) {
  try { return localStorage.getItem('FrameBack.' + key) } catch { return null }
}
export function remember(key: string, value: string) {
  try { localStorage.setItem('FrameBack.' + key, value) } catch { /* in-memory preferences still work */ }
}
const system = matchMedia('(prefers-reduced-motion: reduce)')
const reduce = ref(system.matches)
system.addEventListener('change', event => { reduce.value = event.matches })
const saved = preference('motion')
export const motion = ref<Motion>(saved === 'off' || saved === 'reduce' ? saved : 'auto')
export const moves = computed(() => motion.value === 'auto' && !reduce.value)
watch(motion, mode => {
  document.documentElement.dataset.motion = mode
  remember('motion', mode)
}, { immediate: true })
const savedAutoConnect = preference('autoConnect')
export const autoConnectOnCreate = ref(savedAutoConnect !== 'no')
watch(autoConnectOnCreate, enabled => {
  remember('autoConnect', enabled ? 'yes' : 'no')
})

export function useSpinner(waiting: () => boolean) {
  const delayed = ref(false)
  watch(waiting, (active, _old, cleanup) => {
    delayed.value = false
    if (!active) return
    const timer = setTimeout(() => { delayed.value = true }, 150)
    cleanup(() => clearTimeout(timer))
  }, { immediate: true })
  return computed(() => delayed.value && moves.value)
}

export function focusId(id: string) {
  document.getElementById(id)?.focus({ preventScroll: true })
}

export async function flash(element: string) {
  await nextTick()
  if (!moves.value) return
  const el = document.querySelector(element)
  if (!el) return
  el.classList.add('switched')
  el.addEventListener('animationend', () => el.classList.remove('switched'), { once: true })
}

let anchor: HTMLElement | null = null
let timer: ReturnType<typeof setTimeout> | undefined
export function hideHint() {
  clearTimeout(timer)
  const tip = document.getElementById('tip')
  if (tip) tip.hidden = true
  anchor = null
}

export function installHints() {
  const tip = document.getElementById('tip')!
  function reveal(event: Event) {
    const el = (event.target as Element).closest<HTMLElement>('[data-tip]')
    if (anchor === el) return
    hideHint()
    if (!el) return
    if (el.matches('.session') && !document.body.classList.contains('compact')) {
      const label = el.querySelector('span')
      if (label && label.scrollWidth <= label.clientWidth && !label.textContent?.includes('…')) return
    }
    anchor = el
    timer = setTimeout(() => {
      if (!el.isConnected || !el.dataset.tip) return
      const parent = el.closest('dialog') ?? document.body
      if (tip.parentElement !== parent) parent.append(tip)
      tip.textContent = el.dataset.tip
      tip.hidden = false
      const r = el.getBoundingClientRect()
      tip.style.left = Math.max(6, Math.min(innerWidth - tip.offsetWidth - 6, r.left + (r.width - tip.offsetWidth) / 2)) + 'px'
      tip.style.top = (r.top > tip.offsetHeight + 10 ? r.top - tip.offsetHeight - 6 : r.bottom + 6) + 'px'
    }, 240)
  }
  function leave(e: FocusEvent | PointerEvent) {
    if (!(e.relatedTarget instanceof Node) || !anchor?.contains(e.relatedTarget)) hideHint()
  }
  document.addEventListener('pointerover', reveal)
  document.addEventListener('focusin', reveal)
  document.addEventListener('pointerout', leave)
  document.addEventListener('focusout', leave)
  document.addEventListener('scroll', hideHint, true)
  document.addEventListener('pointerdown', hideHint, true)
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') hideHint()
    if (event.repeat && (event.key === ' ' || event.key === 'Enter') &&
        event.target instanceof HTMLButtonElement) event.preventDefault()
  }, true)
  new MutationObserver(() => {
    if (anchor && (!anchor.isConnected || anchor.dataset.tip !== tip.textContent && !tip.hidden)) hideHint()
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-tip'] })
}
