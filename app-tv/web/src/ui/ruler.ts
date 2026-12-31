let brush: CanvasRenderingContext2D | null | undefined

/** The width of a text on one line, in pixels of the page, before it is drawn; `spacing`: between its letters, in parts of its size */
export function widthOf(text: string, size: number, weight: number, spacing = 0): number {
  if (brush === undefined) brush = document.createElement('canvas').getContext('2d')
  if (!brush) return text.length * size * .55
  brush.font = `${weight} ${size}px 'Inter Display', Inter, 'LG Smart UI', 'SamsungOne', sans-serif`
  return brush.measureText(text).width + spacing * size * text.length
}

/** On how many lines a text goes, in a column `w` wide */
export function linesOf(text: string, w: number, size: number, weight: number): number {
  const space = widthOf(' ', size, weight)
  let lines = 0
  for (const part of text.split('\n')) {
    let x = 0
    lines++
    for (const word of part.split(' ')) {
      const wide = widthOf(word, size, weight)
      if (x && x + wide > w) {
        lines++
        x = 0
      }
      x += wide + space
    }
  }
  return lines
}
