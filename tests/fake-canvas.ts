/** Records what is drawn, with positions on the 1080 × 1920 page. */
export interface Drawn {
  kind: 'text' | 'rect'
  text?: string
  x: number
  y: number
  w?: number
  h?: number
  font: string
  direction: string
  align: string
  alpha: number
}

export function fakeCanvas(width = 1080) {
  const drawn: Drawn[] = []
  let state = { font: '', direction: 'rtl', textAlign: 'start', globalAlpha: 1, scale: 1, moved: false }
  const stack: Array<typeof state> = []
  const page = (n: number) => (n * state.scale * 1080) / width
  const record = (kind: Drawn['kind'], x: number, y: number, extra: Partial<Drawn>) =>
    drawn.push({
      kind, x: page(x), y: page(y), font: state.font, direction: state.direction,
      align: state.textAlign, alpha: state.globalAlpha, ...extra,
    })
  const methods: Record<string, unknown> = {
    save: () => { stack.push({ ...state }) },
    restore: () => { state = stack.pop()! },
    scale: (x: number) => { state.scale *= x },
    fillText: (text: string, x: number, y: number) => record('text', x, y, { text }),
    fillRect: (x: number, y: number, w: number, h: number) => record('rect', x, y, { w: page(w), h: page(h) }),
    // Every letter is half an em wide and a space is a twentieth of an em.
    measureText: (text: string) => {
      const size = parseFloat(/([\d.]+)px/.exec(state.font)![1])
      const letters = text.replace(/[\u064B-\u065F\u0670\u06D6-\u06ED\s]/g, '').length
      const spaces = (text.match(/ /g) ?? []).length
      return { width: letters * size * 0.5 + spaces * size * 0.05 }
    },
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  }
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (_, key: string) => {
      if (key in methods) return methods[key]
      if (key in state) return state[key as keyof typeof state]
      return () => {}
    },
    set: (_, key: string, value) => {
      if (key in state) (state as Record<string, unknown>)[key] = value
      return true
    },
  })
  return { ctx: ctx as unknown as CanvasRenderingContext2D, drawn }
}
