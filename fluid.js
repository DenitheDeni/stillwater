/* ==========================================================================
   StillwaterFluid — Real-Time Interactive Fluid Simulation with Dopamine Taper
   Primary backend: WebGL GPU Navier-Stokes solver (curl, vorticity, pressure,
                    advection, luminous bloom, continuous desaturation & grey fade)
   Fallback backend: Smooth Canvas 2D Eulerian Navier-Stokes fluid solver so the
                     sandbox ALWAYS works smoothly even without float WebGL FBOs.
   Companion FX:     Additive luminous sparks that gracefully die out during taper.
   ========================================================================== */

(function (global) {
  'use strict';

  const PALETTES = {
    prism: [
      [0.13, 0.85, 0.96],
      [0.64, 0.34, 0.98],
      [0.98, 0.28, 0.58],
      [0.24, 0.96, 0.72],
      [1.00, 0.74, 0.22]
    ],
    aurora: [
      [0.14, 0.94, 0.65],
      [0.18, 0.78, 0.98],
      [0.48, 0.42, 0.98],
      [0.26, 0.96, 0.86]
    ],
    ember: [
      [1.00, 0.76, 0.18],
      [0.99, 0.42, 0.14],
      [0.95, 0.20, 0.48],
      [1.00, 0.56, 0.28]
    ],
    ocean: [
      [0.06, 0.78, 0.92],
      [0.20, 0.52, 0.98],
      [0.42, 0.36, 0.96],
      [0.16, 0.92, 0.86]
    ]
  };

  function clamp(v, min, max) {
    return v < min ? min : v > max ? max : v;
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function pickPaletteColor(paletteName, hueShift) {
    const arr = PALETTES[paletteName] || PALETTES.prism;
    const idx = Math.floor(Math.abs(hueShift) % arr.length);
    const next = (idx + 1) % arr.length;
    const frac = Math.abs(hueShift) % 1;
    const c1 = arr[idx];
    const c2 = arr[next];
    return [
      lerp(c1[0], c2[0], frac),
      lerp(c1[1], c2[1], frac),
      lerp(c1[2], c2[2], frac)
    ];
  }

  /* ========================================================================
     BACKEND 1: WEBGL NAVIER-STOKES GPU SOLVER
     ======================================================================== */
  class WebGLFluidBackend {
    constructor(canvas) {
      this.canvas = canvas;
      this.gl = null;
      this.supported = false;
      this.simRes = 128;
      this.dyeRes = 512;
      this.programs = {};
      this.fbos = {};
      this.init();
    }

    init() {
      const params = {
        alpha: false,
        depth: false,
        stencil: false,
        antialias: false,
        preserveDrawingBuffer: false
      };

      let gl = this.canvas.getContext('webgl2', params);
      const isWebGL2 = Boolean(gl);
      if (!gl) {
        gl = this.canvas.getContext('webgl', params) ||
             this.canvas.getContext('experimental-webgl', params);
      }
      if (!gl) return;
      this.gl = gl;

      // Determine supported floating-point render target format
      let halfFloatTexType = null;
      let supportLinear = false;

      if (isWebGL2) {
        gl.getExtension('EXT_color_buffer_float');
        gl.getExtension('EXT_color_buffer_half_float');
        // WebGL2 natively supports linear filtering for HALF_FLOAT textures
        supportLinear = true;
        halfFloatTexType = gl.HALF_FLOAT;
      } else {
        const halfFloat = gl.getExtension('OES_texture_half_float');
        supportLinear = Boolean(gl.getExtension('OES_texture_half_float_linear'));
        if (halfFloat) {
          halfFloatTexType = halfFloat.HALF_FLOAT_OES;
        }
      }

      if (!halfFloatTexType) return;

      const formatRGBA = this.getSupportedFormat(
        gl,
        isWebGL2 ? gl.RGBA16F : gl.RGBA,
        gl.RGBA,
        halfFloatTexType
      );
      const formatRG = this.getSupportedFormat(
        gl,
        isWebGL2 ? gl.RG16F : gl.RGBA,
        isWebGL2 ? gl.RG : gl.RGBA,
        halfFloatTexType
      );
      const formatR = this.getSupportedFormat(
        gl,
        isWebGL2 ? gl.R16F : gl.RGBA,
        isWebGL2 ? gl.RED : gl.RGBA,
        halfFloatTexType
      );

      if (!formatRGBA || !formatRG || !formatR) return;

      this.ext = {
        formatRGBA: formatRGBA,
        formatRG: formatRG,
        formatR: formatR,
        halfFloatTexType: halfFloatTexType,
        supportLinear: supportLinear
      };

      // Fullscreen triangle-strip quad geometry
      this.quadBuffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, -1, 1, 1, 1, 1, -1]), gl.STATIC_DRAW);

      this.indexBuffer = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 0, 2, 3]), gl.STATIC_DRAW);

      if (!this.compileAllShaders()) return;

      this.initFramebuffers();
      this.supported = true;
    }

    getSupportedFormat(gl, internalFormat, format, type) {
      if (this.supportRenderTextureFormat(gl, internalFormat, format, type)) {
        return { internalFormat: internalFormat, format: format };
      }
      if (internalFormat !== gl.RGBA) {
        if (this.supportRenderTextureFormat(gl, gl.RGBA, gl.RGBA, type)) {
          return { internalFormat: gl.RGBA, format: gl.RGBA };
        }
      }
      return null;
    }

    supportRenderTextureFormat(gl, internalFormat, format, type) {
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, 4, 4, 0, format, type, null);

      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);

      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(texture);
      return status === gl.FRAMEBUFFER_COMPLETE;
    }

    compileShader(type, source, keywords) {
      const gl = this.gl;
      let prefix = '';
      if (keywords) {
        for (let i = 0; i < keywords.length; i++) {
          prefix += '#define ' + keywords[i] + '\n';
        }
      }
      const shader = gl.createShader(type);
      gl.shaderSource(shader, prefix + source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        gl.deleteShader(shader);
        return null;
      }
      return shader;
    }

    createProgram(vertSrc, fragSrc, keywords) {
      const gl = this.gl;
      const vs = this.compileShader(gl.VERTEX_SHADER, vertSrc);
      const fs = this.compileShader(gl.FRAGMENT_SHADER, fragSrc, keywords);
      if (!vs || !fs) return null;

      const program = gl.createProgram();
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.bindAttribLocation(program, 0, 'aPosition');
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        gl.deleteProgram(program);
        return null;
      }

      const uniforms = {};
      const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < count; i++) {
        const info = gl.getActiveUniform(program, i);
        if (info) {
          uniforms[info.name] = gl.getUniformLocation(program, info.name);
        }
      }
      return { program: program, uniforms: uniforms };
    }

    compileAllShaders() {
      const baseVertex = [
        'precision highp float;',
        'attribute vec2 aPosition;',
        'varying vec2 vUv;',
        'varying vec2 vL;',
        'varying vec2 vR;',
        'varying vec2 vT;',
        'varying vec2 vB;',
        'uniform vec2 texelSize;',
        'void main () {',
        '  vUv = aPosition * 0.5 + 0.5;',
        '  vL = vUv - vec2(texelSize.x, 0.0);',
        '  vR = vUv + vec2(texelSize.x, 0.0);',
        '  vT = vUv + vec2(0.0, texelSize.y);',
        '  vB = vUv - vec2(0.0, texelSize.y);',
        '  gl_Position = vec4(aPosition, 0.0, 1.0);',
        '}'
      ].join('\n');

      const clearFrag = [
        'precision mediump float;',
        'precision mediump sampler2D;',
        'varying highp vec2 vUv;',
        'uniform sampler2D uTexture;',
        'uniform float value;',
        'void main () {',
        '  gl_FragColor = value * texture2D(uTexture, vUv);',
        '}'
      ].join('\n');

      const splatFrag = [
        'precision highp float;',
        'precision highp sampler2D;',
        'varying vec2 vUv;',
        'uniform sampler2D uTarget;',
        'uniform float aspectRatio;',
        'uniform vec3 color;',
        'uniform vec2 point;',
        'uniform float radius;',
        'void main () {',
        '  vec2 p = vUv - point.xy;',
        '  p.x *= aspectRatio;',
        '  vec3 splat = exp(-dot(p, p) / radius) * color;',
        '  vec3 base = texture2D(uTarget, vUv).xyz;',
        '  gl_FragColor = vec4(base + splat, 1.0);',
        '}'
      ].join('\n');

      const advectionFrag = [
        'precision highp float;',
        'precision highp sampler2D;',
        'varying vec2 vUv;',
        'uniform sampler2D uVelocity;',
        'uniform sampler2D uSource;',
        'uniform vec2 texelSize;',
        'uniform vec2 dyeTexelSize;',
        'uniform float dt;',
        'uniform float dissipation;',
        'vec4 bilerp (sampler2D sam, vec2 uv, vec2 tsize) {',
        '  vec2 st = uv / tsize - 0.5;',
        '  vec2 iuv = floor(st);',
        '  vec2 fuv = fract(st);',
        '  vec4 a = texture2D(sam, (iuv + vec2(0.5, 0.5)) * tsize);',
        '  vec4 b = texture2D(sam, (iuv + vec2(1.5, 0.5)) * tsize);',
        '  vec4 c = texture2D(sam, (iuv + vec2(0.5, 1.5)) * tsize);',
        '  vec4 d = texture2D(sam, (iuv + vec2(1.5, 1.5)) * tsize);',
        '  return mix(mix(a, b, fuv.x), mix(c, d, fuv.x), fuv.y);',
        '}',
        'void main () {',
        '#ifdef MANUAL_FILTERING',
        '  vec2 coord = vUv - dt * bilerp(uVelocity, vUv, texelSize).xy * texelSize;',
        '  vec4 result = bilerp(uSource, coord, dyeTexelSize);',
        '#else',
        '  vec2 coord = vUv - dt * texture2D(uVelocity, vUv).xy * texelSize;',
        '  vec4 result = texture2D(uSource, coord);',
        '#endif',
        '  float decay = 1.0 + dissipation * dt;',
        '  gl_FragColor = result / decay;',
        '}'
      ].join('\n');

      const divergenceFrag = [
        'precision mediump float;',
        'precision mediump sampler2D;',
        'varying highp vec2 vUv;',
        'varying highp vec2 vL;',
        'varying highp vec2 vR;',
        'varying highp vec2 vT;',
        'varying highp vec2 vB;',
        'uniform sampler2D uVelocity;',
        'void main () {',
        '  float L = texture2D(uVelocity, vL).x;',
        '  float R = texture2D(uVelocity, vR).x;',
        '  float T = texture2D(uVelocity, vT).y;',
        '  float B = texture2D(uVelocity, vB).y;',
        '  vec2 C = texture2D(uVelocity, vUv).xy;',
        '  if (vL.x < 0.0) { L = -C.x; }',
        '  if (vR.x > 1.0) { R = -C.x; }',
        '  if (vT.y > 1.0) { T = -C.y; }',
        '  if (vB.y < 0.0) { B = -C.y; }',
        '  float div = 0.5 * (R - L + T - B);',
        '  gl_FragColor = vec4(div, 0.0, 0.0, 1.0);',
        '}'
      ].join('\n');

      const curlFrag = [
        'precision mediump float;',
        'precision mediump sampler2D;',
        'varying highp vec2 vUv;',
        'varying highp vec2 vL;',
        'varying highp vec2 vR;',
        'varying highp vec2 vT;',
        'varying highp vec2 vB;',
        'uniform sampler2D uVelocity;',
        'void main () {',
        '  float L = texture2D(uVelocity, vL).y;',
        '  float R = texture2D(uVelocity, vR).y;',
        '  float T = texture2D(uVelocity, vT).x;',
        '  float B = texture2D(uVelocity, vB).x;',
        '  float vorticity = R - L - T + B;',
        '  gl_FragColor = vec4(0.5 * vorticity, 0.0, 0.0, 1.0);',
        '}'
      ].join('\n');

      const vorticityFrag = [
        'precision highp float;',
        'precision highp sampler2D;',
        'varying vec2 vUv;',
        'varying vec2 vL;',
        'varying vec2 vR;',
        'varying vec2 vT;',
        'varying vec2 vB;',
        'uniform sampler2D uVelocity;',
        'uniform sampler2D uCurl;',
        'uniform float curl;',
        'uniform float dt;',
        'void main () {',
        '  float L = texture2D(uCurl, vL).x;',
        '  float R = texture2D(uCurl, vR).x;',
        '  float T = texture2D(uCurl, vT).x;',
        '  float B = texture2D(uCurl, vB).x;',
        '  float C = texture2D(uCurl, vUv).x;',
        '  vec2 force = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));',
        '  force /= length(force) + 0.0001;',
        '  force *= curl * C;',
        '  force.y *= -1.0;',
        '  vec2 vel = texture2D(uVelocity, vUv).xy;',
        '  vel += force * dt;',
        '  vel = min(max(vel, -1000.0), 1000.0);',
        '  gl_FragColor = vec4(vel, 0.0, 1.0);',
        '}'
      ].join('\n');

      const pressureFrag = [
        'precision mediump float;',
        'precision mediump sampler2D;',
        'varying highp vec2 vUv;',
        'varying highp vec2 vL;',
        'varying highp vec2 vR;',
        'varying highp vec2 vT;',
        'varying highp vec2 vB;',
        'uniform sampler2D uPressure;',
        'uniform sampler2D uDivergence;',
        'void main () {',
        '  float L = texture2D(uPressure, vL).x;',
        '  float R = texture2D(uPressure, vR).x;',
        '  float T = texture2D(uPressure, vT).x;',
        '  float B = texture2D(uPressure, vB).x;',
        '  float divergence = texture2D(uDivergence, vUv).x;',
        '  float pressure = (L + R + B + T - divergence) * 0.25;',
        '  gl_FragColor = vec4(pressure, 0.0, 0.0, 1.0);',
        '}'
      ].join('\n');

      const gradientSubtractFrag = [
        'precision mediump float;',
        'precision mediump sampler2D;',
        'varying highp vec2 vUv;',
        'varying highp vec2 vL;',
        'varying highp vec2 vR;',
        'varying highp vec2 vT;',
        'varying highp vec2 vB;',
        'uniform sampler2D uPressure;',
        'uniform sampler2D uVelocity;',
        'void main () {',
        '  float L = texture2D(uPressure, vL).x;',
        '  float R = texture2D(uPressure, vR).x;',
        '  float T = texture2D(uPressure, vT).x;',
        '  float B = texture2D(uPressure, vB).x;',
        '  vec2 velocity = texture2D(uVelocity, vUv).xy;',
        '  velocity.xy -= vec2(R - L, T - B);',
        '  gl_FragColor = vec4(velocity, 0.0, 1.0);',
        '}'
      ].join('\n');

      // Display shader: vibrant luminous HDR-like fluid at uBoredom=0 -> dull flat grey smudge at uBoredom=1
      const displayFrag = [
        'precision highp float;',
        'precision highp sampler2D;',
        'varying vec2 vUv;',
        'uniform sampler2D uTexture;',
        'uniform vec2 texelSize;',
        'uniform float uSaturation;',
        'uniform float uGlow;',
        'uniform float uBoredom;',
        'void main () {',
        '  vec3 c = texture2D(uTexture, vUv).rgb;',
        '  // Soft multi-tap luminous glow when uGlow is high',
        '  if (uGlow > 0.01) {',
        '    vec2 o = texelSize * 3.2;',
        '    vec3 blur = (',
        '      texture2D(uTexture, vUv + vec2(o.x, o.y)).rgb +',
        '      texture2D(uTexture, vUv + vec2(-o.x, o.y)).rgb +',
        '      texture2D(uTexture, vUv + vec2(o.x, -o.y)).rgb +',
        '      texture2D(uTexture, vUv + vec2(-o.x, -o.y)).rgb',
        '    ) * 0.25;',
        '    c += blur * (0.42 * uGlow);',
        '    // Subtle specular silk highlight from dye gradient',
        '    float lC = length(c);',
        '    float lR = length(texture2D(uTexture, vUv + vec2(texelSize.x * 2.0, 0.0)).rgb);',
        '    float lT = length(texture2D(uTexture, vUv + vec2(0.0, texelSize.y * 2.0)).rgb);',
        '    float spec = clamp((lC - (lR + lT) * 0.5) * 1.4, 0.0, 0.35);',
        '    c += vec3(spec) * uGlow * 0.45;',
        '  }',
        '  // Tone curve so vivid colors glow cleanly without harsh clipping',
        '  c = vec3(1.0) - exp(-c * (1.25 - 0.55 * uBoredom));',
        '  // Continuous desaturation down to flat greyscale',
        '  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));',
        '  vec3 desat = mix(vec3(luma), c, uSaturation);',
        '  // Lift deep obsidian background into flat dull grey as boredom approaches 1.0',
        '  vec3 vividBg = vec3(0.024, 0.027, 0.043);',
        '  vec3 boringBg = vec3(0.325, 0.325, 0.325);',
        '  vec3 bg = mix(vividBg, boringBg, smoothstep(0.45, 0.99, uBoredom));',
        '  // Compress contrast so strokes become faint, unrewarding grey smudges near the end',
        '  float fluidVisibility = mix(1.0, 0.24, smoothstep(0.55, 1.0, uBoredom));',
        '  vec3 finalCol = bg + desat * fluidVisibility;',
        '  // Flatten dynamic range toward matte mid-grey only at the very end',
        '  finalCol = mix(finalCol, vec3(0.36 + luma * 0.12), smoothstep(0.84, 1.0, uBoredom) * 0.55);',
        '  gl_FragColor = vec4(clamp(finalCol, 0.0, 1.0), 1.0);',
        '}'
      ].join('\n');

      const advKeywords = this.ext.supportLinear ? null : ['MANUAL_FILTERING'];
      const p = this.programs;
      p.clear = this.createProgram(baseVertex, clearFrag);
      p.splat = this.createProgram(baseVertex, splatFrag);
      p.advection = this.createProgram(baseVertex, advectionFrag, advKeywords);
      p.divergence = this.createProgram(baseVertex, divergenceFrag);
      p.curl = this.createProgram(baseVertex, curlFrag);
      p.vorticity = this.createProgram(baseVertex, vorticityFrag);
      p.pressure = this.createProgram(baseVertex, pressureFrag);
      p.gradientSubtract = this.createProgram(baseVertex, gradientSubtractFrag);
      p.display = this.createProgram(baseVertex, displayFrag);

      return Boolean(
        p.clear && p.splat && p.advection && p.divergence &&
        p.curl && p.vorticity && p.pressure && p.gradientSubtract && p.display
      );
    }

    getResolution(resolution) {
      const gl = this.gl;
      let aspectRatio = gl.drawingBufferWidth / Math.max(1, gl.drawingBufferHeight);
      if (aspectRatio < 1) aspectRatio = 1.0 / aspectRatio;
      const min = Math.round(resolution);
      const max = Math.round(resolution * aspectRatio);
      if (gl.drawingBufferWidth > gl.drawingBufferHeight) {
        return { width: max, height: min };
      }
      return { width: min, height: max };
    }

    createFBO(w, h, internalFormat, format, type, filter) {
      const gl = this.gl;
      gl.activeTexture(gl.TEXTURE0);
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, w, h, 0, format, type, null);

      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      gl.viewport(0, 0, w, h);
      gl.clear(gl.COLOR_BUFFER_BIT);

      return {
        texture: texture,
        fbo: fbo,
        width: w,
        height: h,
        texelSizeX: 1.0 / w,
        texelSizeY: 1.0 / h,
        attach: function (id) {
          gl.activeTexture(gl.TEXTURE0 + id);
          gl.bindTexture(gl.TEXTURE_2D, texture);
          return id;
        }
      };
    }

    createDoubleFBO(w, h, internalFormat, format, type, filter) {
      let fbo1 = this.createFBO(w, h, internalFormat, format, type, filter);
      let fbo2 = this.createFBO(w, h, internalFormat, format, type, filter);
      return {
        width: w,
        height: h,
        texelSizeX: fbo1.texelSizeX,
        texelSizeY: fbo1.texelSizeY,
        get read() { return fbo1; },
        get write() { return fbo2; },
        swap: function () {
          const tmp = fbo1;
          fbo1 = fbo2;
          fbo2 = tmp;
        }
      };
    }

    initFramebuffers() {
      const gl = this.gl;
      const ext = this.ext;
      const sim = this.getResolution(this.simRes);
      const dye = this.getResolution(this.dyeRes);
      const filter = ext.supportLinear ? gl.LINEAR : gl.NEAREST;

      this.fbos.dye = this.createDoubleFBO(
        dye.width, dye.height, ext.formatRGBA.internalFormat, ext.formatRGBA.format, ext.halfFloatTexType, filter
      );
      this.fbos.velocity = this.createDoubleFBO(
        sim.width, sim.height, ext.formatRG.internalFormat, ext.formatRG.format, ext.halfFloatTexType, filter
      );
      this.fbos.divergence = this.createFBO(
        sim.width, sim.height, ext.formatR.internalFormat, ext.formatR.format, ext.halfFloatTexType, gl.NEAREST
      );
      this.fbos.curl = this.createFBO(
        sim.width, sim.height, ext.formatR.internalFormat, ext.formatR.format, ext.halfFloatTexType, gl.NEAREST
      );
      this.fbos.pressure = this.createDoubleFBO(
        sim.width, sim.height, ext.formatR.internalFormat, ext.formatR.format, ext.halfFloatTexType, gl.NEAREST
      );
    }

    blit(target) {
      const gl = this.gl;
      if (target == null) {
        gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      } else {
        gl.viewport(0, 0, target.width, target.height);
        gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.enableVertexAttribArray(0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
      gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
    }

    splat(x, y, dx, dy, color, radius) {
      const gl = this.gl;
      const aspect = this.canvas.width / Math.max(1, this.canvas.height);
      const splatProg = this.programs.splat;
      const vel = this.fbos.velocity;
      const dye = this.fbos.dye;

      gl.useProgram(splatProg.program);
      gl.uniform1i(splatProg.uniforms.uTarget, vel.read.attach(0));
      gl.uniform1f(splatProg.uniforms.aspectRatio, aspect);
      gl.uniform2f(splatProg.uniforms.point, x, 1.0 - y);
      gl.uniform3f(splatProg.uniforms.color, dx, -dy, 0.0);
      gl.uniform1f(splatProg.uniforms.radius, radius);
      this.blit(vel.write);
      vel.swap();

      gl.uniform1i(splatProg.uniforms.uTarget, dye.read.attach(0));
      gl.uniform3f(splatProg.uniforms.color, color[0], color[1], color[2]);
      gl.uniform1f(splatProg.uniforms.radius, radius * 1.15);
      this.blit(dye.write);
      dye.swap();
    }

    step(dt, cfg) {
      const gl = this.gl;
      const p = this.programs;
      const vel = this.fbos.velocity;
      const dye = this.fbos.dye;
      const curlFBO = this.fbos.curl;
      const divFBO = this.fbos.divergence;
      const presFBO = this.fbos.pressure;

      gl.disable(gl.BLEND);

      // 1. Curl
      gl.useProgram(p.curl.program);
      gl.uniform2f(p.curl.uniforms.texelSize, vel.texelSizeX, vel.texelSizeY);
      gl.uniform1i(p.curl.uniforms.uVelocity, vel.read.attach(0));
      this.blit(curlFBO);

      // 2. Vorticity confinement
      gl.useProgram(p.vorticity.program);
      gl.uniform2f(p.vorticity.uniforms.texelSize, vel.texelSizeX, vel.texelSizeY);
      gl.uniform1i(p.vorticity.uniforms.uVelocity, vel.read.attach(0));
      gl.uniform1i(p.vorticity.uniforms.uCurl, curlFBO.attach(1));
      gl.uniform1f(p.vorticity.uniforms.curl, cfg.curl);
      gl.uniform1f(p.vorticity.uniforms.dt, dt);
      this.blit(vel.write);
      vel.swap();

      // 3. Divergence
      gl.useProgram(p.divergence.program);
      gl.uniform2f(p.divergence.uniforms.texelSize, vel.texelSizeX, vel.texelSizeY);
      gl.uniform1i(p.divergence.uniforms.uVelocity, vel.read.attach(0));
      this.blit(divFBO);

      // 4. Clear pressure slightly
      gl.useProgram(p.clear.program);
      gl.uniform1i(p.clear.uniforms.uTexture, presFBO.read.attach(0));
      gl.uniform1f(p.clear.uniforms.value, 0.8);
      this.blit(presFBO.write);
      presFBO.swap();

      // 5. Pressure Jacobi iterations
      gl.useProgram(p.pressure.program);
      gl.uniform2f(p.pressure.uniforms.texelSize, vel.texelSizeX, vel.texelSizeY);
      gl.uniform1i(p.pressure.uniforms.uDivergence, divFBO.attach(0));
      for (let i = 0; i < 16; i++) {
        gl.uniform1i(p.pressure.uniforms.uPressure, presFBO.read.attach(1));
        this.blit(presFBO.write);
        presFBO.swap();
      }

      // 6. Gradient subtraction
      gl.useProgram(p.gradientSubtract.program);
      gl.uniform2f(p.gradientSubtract.uniforms.texelSize, vel.texelSizeX, vel.texelSizeY);
      gl.uniform1i(p.gradientSubtract.uniforms.uPressure, presFBO.read.attach(0));
      gl.uniform1i(p.gradientSubtract.uniforms.uVelocity, vel.read.attach(1));
      this.blit(vel.write);
      vel.swap();

      // 7. Advect velocity
      gl.useProgram(p.advection.program);
      gl.uniform2f(p.advection.uniforms.texelSize, vel.texelSizeX, vel.texelSizeY);
      gl.uniform2f(p.advection.uniforms.dyeTexelSize, vel.texelSizeX, vel.texelSizeY);
      const velTexId = vel.read.attach(0);
      gl.uniform1i(p.advection.uniforms.uVelocity, velTexId);
      gl.uniform1i(p.advection.uniforms.uSource, velTexId);
      gl.uniform1f(p.advection.uniforms.dt, dt);
      gl.uniform1f(p.advection.uniforms.dissipation, cfg.velocityDissipation);
      this.blit(vel.write);
      vel.swap();

      // 8. Advect dye
      gl.uniform2f(p.advection.uniforms.texelSize, vel.texelSizeX, vel.texelSizeY);
      gl.uniform2f(p.advection.uniforms.dyeTexelSize, dye.texelSizeX, dye.texelSizeY);
      gl.uniform1i(p.advection.uniforms.uVelocity, vel.read.attach(0));
      gl.uniform1i(p.advection.uniforms.uSource, dye.read.attach(1));
      gl.uniform1f(p.advection.uniforms.dissipation, cfg.dyeDissipation);
      this.blit(dye.write);
      dye.swap();

      // 9. Display to screen
      gl.useProgram(p.display.program);
      gl.uniform2f(p.display.uniforms.texelSize, dye.texelSizeX, dye.texelSizeY);
      gl.uniform1i(p.display.uniforms.uTexture, dye.read.attach(0));
      gl.uniform1f(p.display.uniforms.uSaturation, cfg.saturation);
      gl.uniform1f(p.display.uniforms.uGlow, cfg.glow);
      gl.uniform1f(p.display.uniforms.uBoredom, cfg.boredom);
      this.blit(null);
    }

    clear() {
      if (!this.supported) return;
      const gl = this.gl;
      const p = this.programs.clear;
      gl.useProgram(p.program);
      gl.uniform1f(p.uniforms.value, 0.0);

      gl.uniform1i(p.uniforms.uTexture, this.fbos.dye.read.attach(0));
      this.blit(this.fbos.dye.write);
      this.fbos.dye.swap();

      gl.uniform1i(p.uniforms.uTexture, this.fbos.velocity.read.attach(0));
      this.blit(this.fbos.velocity.write);
      this.fbos.velocity.swap();
    }

    resize() {
      if (!this.supported) return;
      this.initFramebuffers();
    }
  }

  /* ========================================================================
     BACKEND 2: CANVAS 2D EULERIAN NAVIER-STOKES FALLBACK
     ======================================================================== */
  class Canvas2DFluidBackend {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.W = 96;
      this.H = 60;
      const size = this.W * this.H;
      this.vx = new Float32Array(size);
      this.vy = new Float32Array(size);
      this.vx0 = new Float32Array(size);
      this.vy0 = new Float32Array(size);
      this.r = new Float32Array(size);
      this.g = new Float32Array(size);
      this.b = new Float32Array(size);
      this.r0 = new Float32Array(size);
      this.g0 = new Float32Array(size);
      this.b0 = new Float32Array(size);
      this.p = new Float32Array(size);
      this.div = new Float32Array(size);

      this.off = document.createElement('canvas');
      this.off.width = this.W;
      this.off.height = this.H;
      this.offCtx = this.off.getContext('2d');
      this.imgData = this.offCtx.createImageData(this.W, this.H);
    }

    idx(x, y) {
      return clamp(x, 0, this.W - 1) + clamp(y, 0, this.H - 1) * this.W;
    }

    splat(nx, ny, dx, dy, color, radius) {
      const cx = nx * this.W;
      const cy = ny * this.H;
      const rad = Math.max(2.2, Math.sqrt(radius) * this.W * 0.45);
      const r2 = rad * rad;
      const minX = Math.max(1, Math.floor(cx - rad * 1.5));
      const maxX = Math.min(this.W - 2, Math.ceil(cx + rad * 1.5));
      const minY = Math.max(1, Math.floor(cy - rad * 1.5));
      const maxY = Math.min(this.H - 2, Math.ceil(cy + rad * 1.5));

      for (let y = minY; y <= maxY; y++) {
        for (let x = minX; x <= maxX; x++) {
          const d2 = (x - cx) * (x - cx) + (y - cy) * (y - cy);
          const w = Math.exp(-d2 / r2);
          const id = x + y * this.W;
          this.vx[id] += dx * 0.032 * w;
          this.vy[id] += dy * 0.032 * w;
          this.r[id] += color[0] * w * 1.25;
          this.g[id] += color[1] * w * 1.25;
          this.b[id] += color[2] * w * 1.25;
        }
      }
    }

    advect(dst, src, vx, vy, dt, decay) {
      const W = this.W;
      const H = this.H;
      const scaleX = dt * W * 0.72;
      const scaleY = dt * H * 0.72;
      const invDecay = 1.0 / (1.0 + decay * dt);

      for (let y = 1; y < H - 1; y++) {
        for (let x = 1; x < W - 1; x++) {
          const id = x + y * W;
          let px = clamp(x - vx[id] * scaleX, 0.5, W - 1.5);
          let py = clamp(y - vy[id] * scaleY, 0.5, H - 1.5);
          const x0 = Math.floor(px);
          const y0 = Math.floor(py);
          const sx = px - x0;
          const sy = py - y0;
          const i00 = x0 + y0 * W;
          const i10 = i00 + 1;
          const i01 = i00 + W;
          const i11 = i01 + 1;
          const top = src[i00] * (1 - sx) + src[i10] * sx;
          const bot = src[i01] * (1 - sx) + src[i11] * sx;
          dst[id] = (top * (1 - sy) + bot * sy) * invDecay;
        }
      }
    }

    project() {
      const W = this.W;
      const H = this.H;
      for (let y = 1; y < H - 1; y++) {
        for (let x = 1; x < W - 1; x++) {
          const id = x + y * W;
          this.div[id] = -0.5 * (
            this.vx[id + 1] - this.vx[id - 1] +
            this.vy[id + W] - this.vy[id - W]
          );
          this.p[id] = 0;
        }
      }
      for (let k = 0; k < 8; k++) {
        for (let y = 1; y < H - 1; y++) {
          for (let x = 1; x < W - 1; x++) {
            const id = x + y * W;
            this.p[id] = (
              this.div[id] +
              this.p[id - 1] + this.p[id + 1] +
              this.p[id - W] + this.p[id + W]
            ) * 0.25;
          }
        }
      }
      for (let y = 1; y < H - 1; y++) {
        for (let x = 1; x < W - 1; x++) {
          const id = x + y * W;
          this.vx[id] -= 0.5 * (this.p[id + 1] - this.p[id - 1]);
          this.vy[id] -= 0.5 * (this.p[id + W] - this.p[id - W]);
        }
      }
    }

    step(dt, cfg) {
      this.advect(this.vx0, this.vx, this.vx, this.vy, dt, cfg.velocityDissipation);
      this.advect(this.vy0, this.vy, this.vx, this.vy, dt, cfg.velocityDissipation);
      this.vx.set(this.vx0);
      this.vy.set(this.vy0);
      this.project();

      this.advect(this.r0, this.r, this.vx, this.vy, dt, cfg.dyeDissipation);
      this.advect(this.g0, this.g, this.vx, this.vy, dt, cfg.dyeDissipation);
      this.advect(this.b0, this.b, this.vx, this.vy, dt, cfg.dyeDissipation);
      this.r.set(this.r0);
      this.g.set(this.g0);
      this.b.set(this.b0);

      // Render into offscreen imageData with identical desaturation & grey fade
      const data = this.imgData.data;
      const sat = cfg.saturation;
      const b = cfg.boredom;
      const bgFactor = clamp((b - 0.30) / 0.66, 0, 1);
      const bgR = lerp(6, 83, bgFactor);
      const bgG = lerp(7, 83, bgFactor);
      const bgB = lerp(11, 83, bgFactor);
      const vis = lerp(1.0, 0.25, clamp((b - 0.45) / 0.55, 0, 1));

      for (let i = 0; i < this.W * this.H; i++) {
        let cr = 1 - Math.exp(-this.r[i] * (1.2 - 0.5 * b));
        let cg = 1 - Math.exp(-this.g[i] * (1.2 - 0.5 * b));
        let cb = 1 - Math.exp(-this.b[i] * (1.2 - 0.5 * b));
        const luma = cr * 0.2126 + cg * 0.7152 + cb * 0.0722;
        cr = lerp(luma, cr, sat);
        cg = lerp(luma, cg, sat);
        cb = lerp(luma, cb, sat);

        const p = i * 4;
        data[p]     = clamp(Math.round(bgR + cr * 255 * vis), 0, 255);
        data[p + 1] = clamp(Math.round(bgG + cg * 255 * vis), 0, 255);
        data[p + 2] = clamp(Math.round(bgB + cb * 255 * vis), 0, 255);
        data[p + 3] = 255;
      }

      this.offCtx.putImageData(this.imgData, 0, 0);
      this.ctx.imageSmoothingEnabled = true;
      this.ctx.drawImage(this.off, 0, 0, this.canvas.width, this.canvas.height);
    }

    clear() {
      this.vx.fill(0);
      this.vy.fill(0);
      this.r.fill(0);
      this.g.fill(0);
      this.b.fill(0);
    }

    resize() {}
  }

  /* ========================================================================
     PUBLIC CONTROLLER: StillwaterFluid
     ======================================================================== */
  class StillwaterFluid {
    constructor(canvas, fxCanvas, options) {
      this.canvas = canvas;
      this.fxCanvas = fxCanvas;
      this.fxCtx = fxCanvas ? fxCanvas.getContext('2d') : null;
      this.onInteract = (options && options.onInteract) || null;

      // Simulation & taper state
      this.running = false;
      this.rafId = null;
      this.lastTime = 0;
      this.hueClock = 0;
      this.flowClock = 0;

      // User controls (will be clamped/overridden by taper ceilings from app.js)
      this.palette = 'prism';
      this.flowMode = 'free'; // 'free' | 'vortex' | 'fountain' | 'still'
      this.userCurl = 0.85;   // 0..1
      this.userBrush = 0.80;  // 0.1..1
      this.userGlow = true;

      // Taper parameters driven by boredom progress (0..1)
      this.taper = {
        boredom: 0,
        saturation: 1,
        glowCap: 1,
        curlMax: 36,
        forceScale: 1,
        radiusScale: 1,
        velocityDissipation: 0.45,
        dyeDissipation: 0.58,
        ambientAllowed: true
      };

      // Pointer tracking
      this.pointers = new Map();
      this.sparks = [];

      // Choose WebGL first, seamless fallback to Canvas 2D
      this.resizeCanvas();
      const webgl = new WebGLFluidBackend(this.canvas);
      if (webgl.supported) {
        this.backend = webgl;
        this.backendType = 'webgl';
      } else {
        this.backend = new Canvas2DFluidBackend(this.canvas);
        this.backendType = 'canvas2d';
      }

      this.bindEvents();
    }

    resizeCanvas() {
      const dpr = Math.min(global.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.floor(global.innerWidth * dpr));
      const h = Math.max(1, Math.floor(global.innerHeight * dpr));
      if (this.canvas.width !== w || this.canvas.height !== h) {
        this.canvas.width = w;
        this.canvas.height = h;
      }
      if (this.fxCanvas && (this.fxCanvas.width !== w || this.fxCanvas.height !== h)) {
        this.fxCanvas.width = w;
        this.fxCanvas.height = h;
      }
    }

    bindEvents() {
      this._onResize = () => {
        this.resizeCanvas();
        if (this.backend && this.backend.resize) {
          this.backend.resize();
        }
      };

      this._onPointerDown = (e) => {
        if (!this.running) return;
        const rect = this.canvas.getBoundingClientRect();
        const x = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
        const y = clamp((e.clientY - rect.top) / Math.max(1, rect.height), 0, 1);
        this.pointers.set(e.pointerId, { x: x, y: y, down: true });

        // Tap splash
        const angle = Math.random() * Math.PI * 2;
        const kick = 140 * this.taper.forceScale * this.userBrush;
        this.addSplat(x, y, Math.cos(angle) * kick, Math.sin(angle) * kick, 1.15);
        if (this.onInteract) this.onInteract(0.55, x);
      };

      this._onPointerMove = (e) => {
        if (!this.running) return;
        const rect = this.canvas.getBoundingClientRect();
        const x = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
        const y = clamp((e.clientY - rect.top) / Math.max(1, rect.height), 0, 1);

        let ptr = this.pointers.get(e.pointerId);
        if (!ptr) {
          ptr = { x: x, y: y, down: e.buttons > 0 };
          this.pointers.set(e.pointerId, ptr);
          return;
        }

        const dx = (x - ptr.x);
        const dy = (y - ptr.y);
        ptr.x = x;
        ptr.y = y;

        const speed = Math.hypot(dx, dy);
        if (speed < 0.0004) return;

        // Allow hover-swirling on desktop when vivid, require drag once boring
        const hoverAllowed = this.taper.boredom < 0.55 && e.pointerType === 'mouse';
        if (!ptr.down && !hoverAllowed) return;

        const power = ptr.down ? 1.0 : 0.42;
        const force = 5600 * this.taper.forceScale * (0.35 + 0.65 * this.userBrush) * power;
        this.addSplat(x, y, dx * force, dy * force, ptr.down ? 1.0 : 0.65);

        if (ptr.down && speed > 0.007 && this.onInteract) {
          this.onInteract(Math.min(1, speed * 16), x);
        }
      };

      this._onPointerUp = (e) => {
        const ptr = this.pointers.get(e.pointerId);
        if (ptr) ptr.down = false;
        if (e.pointerType !== 'mouse') {
          this.pointers.delete(e.pointerId);
        }
      };

      global.addEventListener('resize', this._onResize);
      this.canvas.addEventListener('pointerdown', this._onPointerDown);
      global.addEventListener('pointermove', this._onPointerMove);
      global.addEventListener('pointerup', this._onPointerUp);
      global.addEventListener('pointercancel', this._onPointerUp);
    }

    setUserControls(opts) {
      if (opts.palette !== undefined) this.palette = opts.palette;
      if (opts.flowMode !== undefined) this.flowMode = opts.flowMode;
      if (opts.curl !== undefined) this.userCurl = clamp(opts.curl, 0, 1);
      if (opts.brush !== undefined) this.userBrush = clamp(opts.brush, 0.05, 1);
      if (opts.glow !== undefined) this.userGlow = Boolean(opts.glow);
    }

    /**
     * Update all fluid physics parameters from normalized boredom t in [0, 1].
     */
    setTaperProgress(t) {
      const b = clamp(t, 0, 1);
      // Smooth saturation curve: stays vivid early, holds gentle color past 20% left, hits 0 right at the end
      const sat = clamp(1 - Math.pow(clamp((b - 0.22) / 0.76, 0, 1), 1.25), 0, 1);
      const glowCap = clamp(1 - clamp((b - 0.20) / 0.50, 0, 1), 0, 1);
      const curlMax = lerp(38, 0, clamp((b - 0.24) / 0.62, 0, 1));
      const forceScale = lerp(1.0, 0.14, Math.pow(b, 0.95));
      const radiusScale = lerp(1.0, 0.46, b);

      // Dissipation rises significantly so motion turns heavy, sluggish & fleeting
      const velocityDissipation = lerp(0.35, 3.6, Math.pow(b, 1.4));
      const dyeDissipation = lerp(0.52, 2.4, Math.pow(b, 1.3));

      this.taper.boredom = b;
      this.taper.saturation = sat;
      this.taper.glowCap = glowCap;
      this.taper.curlMax = curlMax;
      this.taper.forceScale = forceScale;
      this.taper.radiusScale = radiusScale;
      this.taper.velocityDissipation = velocityDissipation;
      this.taper.dyeDissipation = dyeDissipation;
      this.taper.ambientAllowed = b < 0.72;
    }

    addSplat(x, y, dx, dy, intensity, explicitColor) {
      const b = this.taper.boredom;
      const baseColor = explicitColor || pickPaletteColor(this.palette, this.hueClock);
      const brightness = lerp(0.72, 0.24, b) * (intensity || 1.0);
      const color = [
        baseColor[0] * brightness,
        baseColor[1] * brightness,
        baseColor[2] * brightness
      ];

      const radius = (0.0012 + 0.0046 * this.userBrush) * this.taper.radiusScale;
      this.backend.splat(x, y, dx, dy, color, radius);

      // Spawn glowing micro-sparks during vivid phase when glow is enabled
      if (this.fxCtx && this.userGlow && this.taper.glowCap > 0.08 && Math.random() < 0.62 * this.taper.glowCap) {
        this.spawnSparks(x, y, dx, dy, baseColor, 2);
      }
    }

    /**
     * Multi-directional swirling burst with offset rays so colors stay distinct
     * instead of adding up to a single overexposed bright blob.
     */
    burst(cx, cy, count) {
      const n = count || 6;
      const originX = typeof cx === 'number' ? cx : 0.2 + Math.random() * 0.6;
      const originY = typeof cy === 'number' ? cy : 0.22 + Math.random() * 0.56;
      const speed = 640 * this.taper.forceScale;
      const pal = PALETTES[this.palette] || PALETTES.prism;

      for (let i = 0; i < n; i++) {
        const angle = (i / n) * Math.PI * 2 + Math.random() * 0.3;
        const offsetX = clamp(originX + Math.cos(angle) * 0.035, 0.05, 0.95);
        const offsetY = clamp(originY + Math.sin(angle) * 0.035, 0.05, 0.95);
        const col = pal[i % pal.length];
        const vx = Math.cos(angle) * speed * (0.7 + Math.random() * 0.45);
        const vy = Math.sin(angle) * speed * (0.7 + Math.random() * 0.45);
        this.addSplat(offsetX, offsetY, vx, vy, 0.58, col);
      }

      if (this.fxCtx && this.userGlow && this.taper.glowCap > 0.1) {
        const col = pal[Math.floor(Math.random() * pal.length)];
        this.spawnSparks(originX, originY, 0, 0, col, 12);
      }
    }

    /**
     * Spawns multiple separate, distinctly colored splashes across the canvas
     * (used for the "Random" button) with balanced brightness so every hue shows clearly.
     */
    randomSplashes() {
      const pal = (PALETTES[this.palette] || PALETTES.prism).slice();
      // Mix in extra rich contrasting hues if palette has fewer than 5 colors
      const extraHues = [
        [0.14, 0.88, 0.94],
        [0.95, 0.32, 0.62],
        [0.98, 0.72, 0.20],
        [0.34, 0.92, 0.56],
        [0.58, 0.38, 0.98]
      ];
      while (pal.length < 5) {
        pal.push(extraHues[pal.length % extraHues.length]);
      }

      // Shuffle palette colors so each splash gets a different color
      for (let i = pal.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = pal[i];
        pal[i] = pal[j];
        pal[j] = tmp;
      }

      // 5 spaced-out zones across the screen so colors don't overlap into white
      const zones = [
        [0.24, 0.32],
        [0.74, 0.30],
        [0.50, 0.48],
        [0.28, 0.68],
        [0.72, 0.66]
      ];
      const count = 4 + Math.floor(Math.random() * 2); // 4 or 5 distinct splashes
      const speed = 620 * this.taper.forceScale;

      for (let i = 0; i < count; i++) {
        const z = zones[i];
        const x = clamp(z[0] + (Math.random() - 0.5) * 0.14, 0.12, 0.88);
        const y = clamp(z[1] + (Math.random() - 0.5) * 0.14, 0.14, 0.84);
        const col = pal[i % pal.length];
        const baseAngle = Math.random() * Math.PI * 2;

        // 2 opposing/angled ribbons per splash for rich swirls without white blowout
        for (let r = 0; r < 2; r++) {
          const ang = baseAngle + r * (Math.PI * 0.85 + Math.random() * 0.4);
          const ox = clamp(x + Math.cos(ang) * 0.02, 0.06, 0.94);
          const oy = clamp(y + Math.sin(ang) * 0.02, 0.06, 0.94);
          const vx = Math.cos(ang) * speed * (0.75 + Math.random() * 0.45);
          const vy = Math.sin(ang) * speed * (0.75 + Math.random() * 0.45);
          this.addSplat(ox, oy, vx, vy, 0.62, col);
        }

        if (this.fxCtx && this.userGlow && this.taper.glowCap > 0.1) {
          this.spawnSparks(x, y, 0, 0, col, 6);
        }
      }
    }

    spawnSparks(nx, ny, dx, dy, rgb, count) {
      if (this.sparks.length > 140) return;
      const w = this.fxCanvas.width;
      const h = this.fxCanvas.height;
      const px = nx * w;
      const py = ny * h;
      const r = Math.round(rgb[0] * 255);
      const g = Math.round(rgb[1] * 255);
      const b = Math.round(rgb[2] * 255);

      for (let i = 0; i < count; i++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = 0.6 + Math.random() * 2.8;
        this.sparks.push({
          x: px + (Math.random() - 0.5) * 14,
          y: py + (Math.random() - 0.5) * 14,
          vx: Math.cos(ang) * spd + clamp(dx * 0.008, -4, 4),
          vy: Math.sin(ang) * spd + clamp(dy * 0.008, -4, 4),
          size: 1.5 + Math.random() * 2.8,
          life: 1.0,
          decay: 0.02 + Math.random() * 0.025,
          color: r + ',' + g + ',' + b
        });
      }
    }

    stepSparks() {
      if (!this.fxCtx) return;
      const ctx = this.fxCtx;
      ctx.clearRect(0, 0, this.fxCanvas.width, this.fxCanvas.height);
      if (this.sparks.length === 0) return;

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (let i = this.sparks.length - 1; i >= 0; i--) {
        const s = this.sparks[i];
        s.x += s.vx;
        s.y += s.vy;
        s.vx *= 0.96;
        s.vy *= 0.96;
        s.life -= s.decay;
        if (s.life <= 0) {
          this.sparks.splice(i, 1);
          continue;
        }
        const alpha = s.life * this.taper.glowCap * 0.85;
        if (alpha <= 0.01) continue;
        ctx.fillStyle = 'rgba(' + s.color + ',' + alpha.toFixed(3) + ')';
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.size * s.life, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    stepFlowModes(dt) {
      if (!this.taper.ambientAllowed || this.flowMode === 'still') return;
      this.flowClock += dt;
      const strength = clamp(1 - this.taper.boredom / 0.62, 0, 1);

      if (this.flowMode === 'vortex') {
        // Swirling orbital emitters
        const a1 = this.flowClock * 2.1;
        const r = 0.2;
        const x1 = 0.5 + Math.cos(a1) * r;
        const y1 = 0.5 + Math.sin(a1) * r;
        const vx1 = -Math.sin(a1) * 420 * strength;
        const vy1 = Math.cos(a1) * 420 * strength;
        this.addSplat(x1, y1, vx1, vy1, 0.72 * strength);

        const a2 = a1 + Math.PI;
        const x2 = 0.5 + Math.cos(a2) * r;
        const y2 = 0.5 + Math.sin(a2) * r;
        this.addSplat(x2, y2, -vx1, -vy1, 0.72 * strength);
      } else if (this.flowMode === 'fountain') {
        // Upward rising neon plumes from bottom
        if (Math.random() < 0.45) {
          const x = 0.25 + 0.5 * (0.5 + 0.5 * Math.sin(this.flowClock * 1.4));
          const vx = (Math.random() - 0.5) * 140 * strength;
          const vy = -(540 + Math.random() * 240) * strength;
          this.addSplat(x, 0.92, vx, vy, 0.85 * strength);
        }
      }
    }

    start() {
      if (this.running) return;
      this.running = true;
      this.resizeCanvas();
      if (this.backend && this.backend.resize) this.backend.resize();
      this.backend.clear();
      this.sparks = [];
      this.lastTime = performance.now();

      const loop = (now) => {
        if (!this.running) return;
        const dt = Math.min(0.033, Math.max(0.008, (now - this.lastTime) / 1000));
        this.lastTime = now;
        this.hueClock += dt * (0.65 * (1 - this.taper.boredom * 0.85));

        this.stepFlowModes(dt);

        const effectiveGlow = this.userGlow ? this.taper.glowCap : 0;
        const effectiveCurl = this.taper.curlMax * this.userCurl;

        this.backend.step(dt, {
          curl: effectiveCurl,
          velocityDissipation: this.taper.velocityDissipation,
          dyeDissipation: this.taper.dyeDissipation,
          saturation: this.taper.saturation,
          glow: effectiveGlow,
          boredom: this.taper.boredom
        });

        this.stepSparks();
        this.rafId = global.requestAnimationFrame(loop);
      };

      this.rafId = global.requestAnimationFrame(loop);
    }

    stop() {
      this.running = false;
      if (this.rafId) {
        global.cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      this.pointers.clear();
      this.sparks = [];
    }
  }

  global.StillwaterFluid = StillwaterFluid;
})(window);
