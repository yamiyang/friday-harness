import { star } from './mark.js'
import { Muser } from 'muser'
import { ThreeStage } from 'muser-three'
import {
  Group,
  Mesh,
  CanvasTexture,
  PlaneGeometry,
  MeshBasicMaterial,
  ShaderMaterial,
  SRGBColorSpace,
  CylinderGeometry,
  Color,
  BoxGeometry,
} from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'

// Studio reflections and subtle pigment noise. Light stays fixed while the case turns.
function shell(tint, gloss) {
  return new ShaderMaterial({
    uniforms: { tint: { value: new Color(tint) }, gloss: { value: gloss } },
    vertexShader: `
      varying vec3 norm, eye, point;
      void main() {
        point=position;
        vec4 p=modelViewMatrix*vec4(position,1.);
        eye=-p.xyz;
        norm=normalMatrix*normal;
        gl_Position=projectionMatrix*p;
      }`,
    fragmentShader: `
      varying vec3 norm, eye, point;
      uniform vec3 tint;
      uniform float gloss;
      void main() {
        vec3 n=normalize(norm), v=normalize(eye);
        vec3 r=reflect(-v,n);
        float key=max(dot(n, normalize(vec3(-.58,.83,.75))),0.);
        float edge=pow(1.-abs(dot(v,n)),3.);
        float light=.335+.16*n.y+.48*key+.21*max(0.,n.z);
        vec3 color=tint*light;
        color+=vec3(1.,.31,.08)*max(0.,-n.y)*.16*(tint+.05);
        color+=gloss*(.27*pow(max(0.,dot(r,normalize(vec3(-.55,.88,.05)))),10.)+
           .18*pow(max(0.,dot(r,normalize(vec3(.6,.84,-.3)))),14.)+
           .26*pow(max(0.,dot(r,normalize(vec3(1.,.4,-.4)))),18.)+.14*edge);
        color+=.018*(fract(sin(dot(floor(point*620.),vec3(12.9898,78.233,35.237)))*43758.545)-.5)*(color+.05);
        gl_FragColor=vec4(color,1.);
        #include <colorspace_fragment>
      }`,
  })
}
const cream = 0xfaf7ee,
  silver = 0xd2ccbf,
  shadow = 0x38332f,
  black = 0x19191a,
  orange = 0xff4900
const depth = 3.35,
  front = depth / 2
function assembly({ scene, camera, own }) {
  const materials = new Map(),
    shapes = new Map()
  function solid(parent, x, y, z, shape, paint, gloss = 0.64) {
    const key = paint + '/' + gloss
    if (typeof paint === 'number') {
      if (!materials.has(key)) materials.set(key, own(shell(paint, gloss)))
      paint = materials.get(key)
    }
    const mesh = new Mesh(shape, paint)
    mesh.position.set(x, y, z)
    parent.add(mesh)
    return mesh
  }
  function box(p, x, y, z, w, h, d, r, color, gloss) {
    const key = [w, h, d, r].join()
    if (!shapes.has(key))
      shapes.set(
        key,
        own(r ? new RoundedBoxGeometry(w, h, d, r > 0.09 ? 6 : 2, r) : new BoxGeometry(w, h, d)),
      )
    return solid(p, x, y, z, shapes.get(key), color, gloss)
  }
  function disk(p, x, y, z, r, d, color, gloss) {
    const obj = solid(p, x, y, z, own(new CylinderGeometry(r, r, d, 48)), color, gloss)
    obj.rotation.x = Math.PI / 2
    return obj
  }
  function print(p, x, y, z, w, h, draw, width = 1024) {
    const surface = document.createElement('canvas')
    surface.width = width
    surface.height = Math.round((width * h) / w)
    const c = surface.getContext('2d')
    c.scale(width / w, width / w)
    draw(c, w, h)
    const map = own(new CanvasTexture(surface))
    map.colorSpace = SRGBColorSpace
    map.anisotropy = 8
    const mat = own(new MeshBasicMaterial({ map, transparent: true, depthWrite: false }))
    return solid(p, x, y, z, own(new PlaneGeometry(w, h)), mat)
  }
  function label(p, x, y, z, text, size, color = '#201f1b', w = 1.08) {
    return print(
      p,
      x,
      y,
      z,
      w,
      size * 1.5,
      (c, w, h) => {
        c.fillStyle = color
        c.textAlign = 'center'
        c.textBaseline = 'middle'
        c.font = 'bold ' + size + 'px Arial, sans-serif'
        c.fillText(text, w / 2, h * 0.52)
      },
      512,
    )
  }
  function bevel(p, x, y, w, h) {
    box(p, x, y, front - 0.044, w + 0.09, h + 0.09, 0.124, 0.06, silver)
    box(p, x, y, front + 0.003, w + 0.04, h + 0.04, 0.087, 0.042, shadow, 0.25)
    box(p, x, y, front + 0.035, w, h, 0.08, 0.038, 0x111113, 0.18)
  }
  function group(parent) {
    const g = new Group()
    parent.add(g)
    return g
  }
  const device = group(scene)
  const [base, core, head] = [0, 1, 2].map((i) => {
    const p = group(device),
      h = [0.98, 0.94, 1.73][i]
    box(p, 0, 0, 0, 4.25, h, depth, 0.17, cream)
    box(p, 0, -h / 2 - 0.012, 0, 4.02, 0.125, 3.15, 0.058, shadow, 0.32)
    box(p, 0, -h / 2 - 0.066, 0, 3.93, 0.09, 3.08, 0.04, black, 0.28)
    // Cut side grilles into both cheeks, with a thin moulded lip.
    for (const side of [-1, 1]) {
      const wall = group(p)
      wall.rotation.y = (side * Math.PI) / 2
      for (let j = 0; j < (i === 2 ? 15 : 10); j++) {
        const x = (j * 0.103 - 1.36) * side
        box(wall, x, 0.0, 2.12, 0.065, h * 0.53, 0.022, 0.011, 0x958e85, 0.14)
        box(wall, x, 0.009, 2.128, 0.048, h * 0.53 - 0.012, 0.019, 0.009, shadow, 0.13)
      }
      for (const x of [1.37 * side, -1.39 * side]) {
        if (x * side < 0) continue
        disk(wall, x, -h * 0.2, 2.125, 0.051, 0.014, 0x837970)
        disk(wall, x, -h * 0.2, 2.134, 0.036, 0.012, silver)
        box(wall, x, -h * 0.2, 2.143, 0.044, 0.009, 0.005, 0, shadow).rotation.z = 0.65
      }
    }
    // Rear connectors make the back view informative as well.
    const back = group(p)
    back.rotation.y = Math.PI
    bevel(back, -0.75, 0, 1.87, 0.47)
    for (let j = 0; j < 3; j++) {
      box(back, -1.34 + j * 0.6, 0, front + 0.071, 0.44, 0.22, 0.05, 0.022, silver)
      box(back, -1.34 + j * 0.6, 0, front + 0.09, 0.38, 0.16, 0.044, 0.02, black)
      box(back, -1.34 + j * 0.6, 0, front + 0.111, 0.26, 0.034, 0.018, 0.008, 0xe15122)
    }
    label(
      back,
      1,
      0,
      front + 0.004,
      ['01   /   AGENT', '02   /   BEING', '03   /   CHAT'][i],
      0.16,
      '#252222',
      1.65,
    )
    if (i < 2) {
      box(p, 0, h / 2, 0.0, 3.76, 0.045, 2.9, 0.022, silver)
      box(p, 0, h / 2 + 0.03, 0, 3.66, 0.042, 2.8, 0.02, shadow)
      for (const x of [-1.55, 1.55])
        for (const z of [-1.14, 1.14]) {
          box(p, x, h / 2 + 0.095, z, 0.23, 0.14, 0.23, 0.04, 0xe97437)
        }
      // Soft occlusion at the join.
      print(
        p,
        0,
        h / 2 + 0.066,
        0,
        3.76,
        2.94,
        (c, w, h) => {
          c.fillStyle = 'rgba(0,0,0,.34)'
          c.fillRect(0, 0, w, h)
        },
        64,
      ).rotation.x = -Math.PI / 2
    }
    return p
  })

  for (const x of [-1.59, 1.59])
    for (const z of [-1.1, 1.1]) box(base, x, -0.66, z, 0.54, 0.16, 0.46, 0.07, black)
  const logo = (c, w, h) => star(c, w / 2, h / 2, Math.min(w, h) * 0.98)
  print(base, -1.55, 0, front + 0.006, 0.49, 0.43, logo, 256)
  label(base, -0.8, 0.006, front + 0.005, 'AGENT', 0.194)
  for (let i = 0; i < 12; i++) {
    const x = 0.058 + i * 0.084
    box(base, x, 0, front - 0.002, 0.047, 0.357, 0.018, 0.009, 0x615d56, 0.21)
    box(base, x, 0.014, front + 0.005, 0.039, 0.325, 0.012, 0.006, 0x282725, 0.1)
  }
  disk(base, 1.536, 0, front, 0.3, 0.045, 0xb7ae9f)
  disk(base, 1.536, 0, front + 0.038, 0.273, 0.051, shadow, 0.2)
  const power = group(base)
  power.name = 'power'
  disk(power, 1.536, 0, front + 0.073, 0.239, 0.11, orange, 0.25)
  print(
    power,
    1.536,
    0,
    front + 0.132,
    0.244,
    0.244,
    (c, w, h) => {
      c.lineWidth = 0.022
      c.strokeStyle = '#fff8eb'
      c.lineCap = 'round'
      c.beginPath()
      c.arc(0.122, 0.132, 0.088, -1, Math.PI + 1)
      c.stroke()
      c.beginPath()
      c.moveTo(0.122, 0.022)
      c.lineTo(0.122, 0.114)
      c.stroke()
    },
    128,
  )
  label(core, -1.283, 0, front + 0.006, 'BEING', 0.198)
  bevel(core, 0.555, 0, 2.456, 0.51)
  const level = own(
    new ShaderMaterial({
      uniforms: { phase: { value: 0 } },
      vertexShader: `
      varying vec2 st;
      void main(){
        st=uv;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
      fragmentShader: `
      varying vec2 st;
      uniform float phase;
      void main(){
        vec2 p=(st-.5)*vec2(43.,10.3);
        vec2 cell=floor(p+.5);
        float i=cell.x+20.;
        float amp=sin(i*.214-phase*.68);
        float rows=floor(.5+abs(sin(i*.72+phase))*(.7+3.9*amp*amp*amp*amp));
        float d=max(abs(p.x-cell.x)*1.1,abs(p.y-cell.y));
        float lit=step(abs(cell.y),rows)*step(abs(cell.x),20.);
        float diode=1.-smoothstep(.27,.38,d);
        gl_FragColor=vec4(vec3(1.,.35,.105),lit*(.17+.83*diode));
      }`,
      transparent: true,
      depthWrite: false,
    }),
  )
  const waveform = solid(core, 0.555, 0, front + 0.078, own(new PlaneGeometry(2.41, 0.474)), level)
  waveform.name = 'dial'
  // CRT bezel, printed speaker holes, and a dial with a milled edge.
  box(head, -0.388, 0, front - 0.07, 2.95, 1.435, 0.197, 0.097, 0xb6b0a6)
  box(head, -0.388, 0, front - 0.036, 2.878, 1.374, 0.218, 0.106, black, 0.22)
  box(head, -0.388, 0, front + 0.064, 2.708, 1.22, 0.142, 0.071, 0x0b0b0c, 0.12)
  const screens = ['smile', 'blink', 'joy', 'sleep'].map((face) =>
    print(
      head,
      -0.388,
      0,
      front + 0.137,
      2.616,
      1.139,
      (c, w, h) => {
        const g = c.createLinearGradient(0, 0, 0.4, h)
        g.addColorStop(0, '#282626')
        g.addColorStop(0.56, '#161515')
        g.addColorStop(1, '#211d1c')
        c.fillStyle = g
        c.beginPath()
        c.roundRect(0, 0, w, h, 0.09)
        c.fill()
        c.fillStyle = 'rgba(255,237,215,.064)'
        for (let i = 0; i < 64; i++)
          for (let j = 0; j < 27; j++) c.fillRect(0.031 + i * 0.04, 0.035 + 0.04 * j, 0.022, 0.022)
        c.fillStyle = '#ff6925'
        c.shadowColor = '#ff3c00'
        c.shadowBlur = 14
        function pixel(x, y) {
          c.fillRect(w / 2 + (x - 0.42) * 0.062, 0.18 + 0.062 * y, 0.052, 0.052)
        }
        if (face !== 'sleep') {
          for (const x of [-7, 7]) {
            if (face === 'smile') {
              for (let dx = -1; dx <= 1; dx++)
                for (let j = 1; j < 8; j++) {
                  if (Math.abs(dx) === 1 && (j === 1 || j === 7)) continue
                  pixel(x + dx, j)
                }
            } else {
              for (let dx = -3; dx <= 3; dx++) {
                const y = face === 'joy' ? 3 + Math.abs(dx) : 6
                pixel(x + dx, y)
                pixel(x + dx, y + 1)
              }
            }
          }
          for (let x = -4; x <= 4; x++) {
            const y = 12 - Math.max(0, Math.abs(x) - 2)
            pixel(x, y)
            pixel(x, y - 1)
          }
        }
        c.shadowBlur = 0
        c.fillStyle = 'rgba(255,255,255,.048)'
        c.beginPath()
        c.moveTo(0.05, 0.26)
        c.quadraticCurveTo(0.05, 0.05, 0.18, 0.05)
        c.lineTo(1.64, 0.05)
        c.lineTo(0.81, 1.1)
        c.lineTo(0.05, 1.1)
        c.fill()
      },
      1280,
    ),
  )
  for (const screen of screens) screen.name = 'face'
  label(head, 1.463, 0.502, front + 0.005, 'CHAT', 0.178)
  print(
    head,
    1.46,
    0.162,
    front + 0.005,
    0.68,
    0.31,
    (c) => {
      for (let i = 0; i < 8; i++)
        for (let j = 0; j < 4; j++) {
          c.beginPath()
          c.arc(0.047 + i * 0.084, 0.04 + j * 0.076, 0.024, 0, 7)
          c.fillStyle = '#332f2b'
          c.fill()
        }
    },
    256,
  )
  const dial = group(head)
  dial.position.set(1.47, -0.379, front)
  dial.name = 'dial'
  disk(dial, 0, 0, 0, 0.291, 0.046, 0x968d82)
  disk(dial, 0, 0, 0.031, 0.266, 0.075, black)
  disk(dial, 0, 0, 0.128, 0.245, 0.21, 0xc53900, 0.28)
  disk(dial, 0, 0, 0.21, 0.232, 0.078, orange, 0.24)
  box(dial, 0, 0.127, 0.254, 0.021, 0.155, 0.015, 0.004, cream)
  for (let j = 0; j < 48; j++) {
    const a = (j * Math.PI) / 24
    box(
      dial,
      0.242 * Math.sin(a),
      0.242 * Math.cos(a),
      0.145,
      0.014,
      0.017,
      0.14,
      0.006,
      orange,
      0.36,
    ).rotation.z = -a
  }
  // Inset vents on top.
  for (let i = 0; i < 19; i++) {
    box(head, (i - 9) * 0.114, 0.864, -0.813, 0.061, 0.016, 0.743, 0.008, 0x827d72, 0.12)
    box(head, (i - 9) * 0.114, 0.868, -0.812, 0.05, 0.013, 0.696, 0.006, shadow, 0.1)
  }
  print(head, 0, 0.87, 0.49, 0.88, 0.79, logo, 256).rotation.x = -Math.PI / 2
  camera.position.z = 16
  camera.fov = 25
  return ({ yaw, pitch, split, phase, blink, joy, on, angle, press }) => {
    level.uniforms.phase.value = phase
    waveform.visible = on
    dial.rotation.z = -angle
    power.position.z = press ? -0.053 : 0
    head.rotation.y = on ? Math.sin(phase * 0.56) * 0.067 : 0
    head.rotation.x = on ? Math.sin(phase * 0.94) * 0.023 : 0
    device.rotation.set(pitch, yaw, 0, 'XYZ')
    device.scale.setScalar(1 - 0.164 * split)
    base.position.y = -1.501 - 0.725 * split
    core.position.y = -0.409
    head.position.y = 1.056 + 0.725 * split
    const face = !on ? 3 : joy ? 2 : blink ? 1 : 0
    screens.forEach((screen, i) => (screen.visible = i === face))
  }
}

export const resting = { yaw: -0.54, pitch: 0.325, split: 0 }

export function createInstrument(redraw) {
  const canvas = document.createElement('canvas')
  const frame = document.createElement('canvas')
  const c = frame.getContext('2d')
  const px = Math.min(2, Math.max(1.35, devicePixelRatio))
  canvas.width = canvas.height = frame.width = frame.height = Math.round(760 * px)
  if (!canvas.getContext('webgl2', { alpha: true, antialias: true })) return
  class Instrument extends ThreeStage {
    state = { ...resting, phase: 0, angle: 0, press: false, blink: false, on: true, joy: false }
    render(context) {
      const update = assembly(context)
      return () => update(this.state)
    }
    rendered() {
      c.clearRect(0, 0, frame.width, frame.height)
      c.drawImage(canvas, 0, 0)
      frame.dataset.power = this.state.on ? 'on' : 'off'
    }
    updated() {
      this.rendered()
      redraw()
    }
  }
  const instrument = new Instrument({
    canvas,
    width: 760,
    height: 760,
    pixelRatio: px,
    alpha: true,
  })
  const app = new Muser([instrument])
  app.render()
  const device = {
    frame,
    pick(x, y) {
      let mesh = instrument.pickObject(x * 760, y * 760)?.mesh
      if (!mesh) return
      while (mesh && !mesh.name) mesh = mesh.parent
      return mesh?.name || 'body'
    },
    change: (patch) => instrument.setState(patch),
    destroy: () => app.destroy(),
  }
  canvas.addEventListener(
    'webglcontextlost',
    () => {
      device.frame = null
      device.change = () => {}
      app.destroy()
      redraw()
    },
    { once: true },
  )
  return device
}
