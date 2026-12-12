import { useEffect, useRef, useState } from 'react'

// Slow green currents behind every screen: contour lines of a moving
// height field, like a riverbed seen from above ('cauce'). It is decoration:
// hidden from assistive tech, still with reduced motion, paused when the tab
// is hidden, and simply absent where WebGL 2 isn't available.

const VERTEX = `#version 300 es
in vec2 a;
void main() { gl_Position = vec4(a, 0.0, 1.0); }`

const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 size;    // px
uniform float time;   // seconds
uniform vec3 tint;
uniform float strength;
out vec4 color;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x),
             mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
void main() {
  // Wide and low, so the lines run across the page like water.
  vec2 p = gl_FragCoord.xy / 900.0 * vec2(1.0, 1.9);
  vec2 drift = vec2(time * 0.035, 0.0);
  vec2 warp = vec2(noise(p * 1.4 - drift), noise(p * 1.4 + 7.0 + drift * 0.6));
  float h = 0.68 * noise(p * 1.1 + warp * 1.3 - drift) + 0.32 * noise(p * 2.3 + warp - drift * 1.4);

  float bands = h * 17.0;
  float edge = abs(fract(bands) - 0.5);
  float line = 1.0 - smoothstep(0.0, fwidth(bands) * 1.4, 0.5 - edge);

  // Two lights that wander under the water and bend with it, so there is
  // always some green on screen for the glass to pick up.
  vec2 uv = gl_FragCoord.xy / size + (warp - 0.5) * 0.35;
  vec2 one = vec2(0.80 + 0.10 * sin(time * 0.11), 0.62 + 0.16 * cos(time * 0.09));
  vec2 two = vec2(0.16 + 0.12 * cos(time * 0.08), 0.24 + 0.14 * sin(time * 0.10));
  float glow = smoothstep(0.55, 0.0, distance(uv, one)) + 0.8 * smoothstep(0.5, 0.0, distance(uv, two));
  glow = min(glow, 1.0) * (0.55 + 0.9 * h);

  float a = min(line * (0.12 + 0.30 * glow) + glow * 0.30, 1.0) * strength;
  // Deeper than the buttons' green, which turns grey at a low opacity.
  color = vec4(tint * vec3(0.62, 1.0, 0.86) * a, a);
}`

const FRAME_MS = 1000 / 30

function program(gl: WebGL2RenderingContext): WebGLProgram | undefined {
  const p = gl.createProgram()
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const s = gl.createShader(type)
    if (!s) return undefined
    gl.shaderSource(s, source)
    gl.compileShader(s)
    gl.attachShader(p, s)
    gl.deleteShader(s)
  }
  gl.linkProgram(p)
  return gl.getProgramParameter(p, gl.LINK_STATUS) ? p : undefined
}

export function FlowBackground() {
  const ref = useRef<HTMLCanvasElement>(null)
  // Goes up when the browser gives the GPU back after a reset: set up again.
  const [restored, setRestored] = useState(0)

  useEffect(() => {
    const canvas = ref.current
    const gl = canvas?.getContext('webgl2', { antialias: false, powerPreference: 'low-power' })
    if (!canvas || !gl) return
    const p = program(gl)
    if (!p) return

    const buffer = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    gl.useProgram(p)
    const a = gl.getAttribLocation(p, 'a')
    gl.enableVertexAttribArray(a)
    gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0)
    const uniform = (name: string) => gl.getUniformLocation(p, name)
    const [size, time, tint, strength] = ['size', 'time', 'tint', 'strength'].map(uniform)

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    const dark = window.matchMedia('(prefers-color-scheme: dark)')
    let frame = 0
    let last = -Infinity
    // Accumulated, so the water doesn't jump after the tab was hidden.
    let elapsed = 20

    const draw = () => {
      // One pixel per CSS pixel is enough for something this soft.
      const { clientWidth: w, clientHeight: h } = canvas
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
        gl.viewport(0, 0, w, h)
      }
      const style = getComputedStyle(canvas)
      const [r, g, b] = (style.color.match(/[\d.]+/g) ?? ['111', '181', '151']).map(Number)
      gl.uniform2f(size, w, h)
      gl.uniform1f(time, elapsed)
      gl.uniform3f(tint, r / 255, g / 255, b / 255)
      gl.uniform1f(strength, style.colorScheme.includes('dark') ? 1 : 0.7)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick)
      const delta = now - last
      if (delta < FRAME_MS - 2) return
      last = now
      elapsed += Math.min(delta, 100) / 1000
      draw()
    }
    const start = () => {
      cancelAnimationFrame(frame)
      if (reduced.matches) draw()
      else if (!document.hidden) frame = requestAnimationFrame(tick)
    }

    // Without preventDefault the browser never restores it.
    const onLost = (e: Event) => {
      e.preventDefault()
      cancelAnimationFrame(frame)
    }
    const onRestored = () => setRestored((n) => n + 1)
    canvas.addEventListener('webglcontextlost', onLost)
    canvas.addEventListener('webglcontextrestored', onRestored)

    start()
    reduced.addEventListener('change', start)
    dark.addEventListener('change', start)
    window.addEventListener('resize', start)
    document.addEventListener('visibilitychange', start)
    return () => {
      cancelAnimationFrame(frame)
      canvas.removeEventListener('webglcontextlost', onLost)
      canvas.removeEventListener('webglcontextrestored', onRestored)
      reduced.removeEventListener('change', start)
      dark.removeEventListener('change', start)
      window.removeEventListener('resize', start)
      document.removeEventListener('visibilitychange', start)
      gl.deleteBuffer(buffer)
      gl.deleteProgram(p)
    }
  }, [restored])

  return <canvas ref={ref} aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10 size-full text-accent" />
}
