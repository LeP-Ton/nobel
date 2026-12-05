export interface SceneFraming {
  x: number;
  y: number;
  offsetX: number;
  offsetY: number;
}

interface LaboratoryRenderer {
  resize(
    width: number,
    height: number,
    pixelRatio: number,
    framing: SceneFraming,
  ): void;
  render(seconds: number): void;
  dispose(): void;
}

const VERTEX_SHADER = `
attribute vec2 a_position;
varying vec2 v_screen;
void main() {
  gl_Position = vec4(a_position, 0.0, 1.0);
  // 图像采样以左上角为原点，构图参数可以直接对应 CSS 的 object-position。
  v_screen = vec2(a_position.x * 0.5 + 0.5, 0.5 - a_position.y * 0.5);
}
`;

function fragmentShader(precision: "highp" | "mediump") {
  return `
precision ${precision} float;
uniform sampler2D u_image;
uniform vec2 u_uvScale;
uniform vec2 u_uvOffset;
uniform vec4 u_phase;
uniform float u_strength;
uniform vec2 u_sourcePixel;
varying vec2 v_screen;

float cyanEmission(vec3 color) {
  float chroma = smoothstep(0.025, 0.18, min(color.g, color.b) - color.r);
  float light = smoothstep(0.12, 0.46, max(color.g, color.b));
  return chroma * light;
}

vec3 exposeEmission(vec3 color, float change) {
  // 压低高光的增亮幅度，使光束在峰值仍保有原图纹理和色相。
  float peak = max(color.r, max(color.g, color.b));
  float highlight = 1.0 - 0.72 * smoothstep(0.54, 0.98, peak);
  float gain = 1.0 + min(change, 0.0) + max(change, 0.0) * highlight;
  return color * min(gain, 1.0 / max(peak, 0.001));
}

float inwardPulse(float distance, float phase) {
  // 相位增加时，波峰在两个半轴上都朝向距离为零的晶格。
  float position = fract(distance / 0.113 + phase);
  float glow = smoothstep(0.08, 0.50, position)
    * (1.0 - smoothstep(0.50, 0.94, position));
  float crest = smoothstep(0.37, 0.51, position)
    * (1.0 - smoothstep(0.51, 0.69, position));
  return glow * 0.72 + crest * 0.28;
}

void main() {
  vec2 uv = v_screen * u_uvScale + u_uvOffset;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    gl_FragColor = vec4(0.0);
    return;
  }

  vec4 original = texture2D(u_image, uv);
  if (u_strength <= 0.0) {
    gl_FragColor = original;
    return;
  }

  vec2 delta = uv - vec2(0.643, 0.452);
  vec2 distance = abs(delta);
  bool nearCrystalOrSideBeams = distance.x <= 0.225 && distance.y <= 0.165;
  bool nearVerticalBeams = distance.x <= 0.025 && uv.y >= 0.188 && uv.y <= 0.687;
  if (!nearCrystalOrSideBeams && !nearVerticalBeams) {
    gl_FragColor = original;
    return;
  }

  vec3 color = original.rgb;
  vec2 local = delta / vec2(0.095, 0.165);
  float crystalMask = 1.0 - smoothstep(0.62, 1.0, length(local));
  if (crystalMask > 0.0) {
    // 按源图像素重采样原有晶格，边缘逐渐恢复原位，避免裁切接缝。
    vec2 ripple = vec2(
      sin(local.y * 8.0 + local.x * 2.7 - u_phase.y),
      cos(local.x * 7.5 - local.y * 3.5 - u_phase.z)
    );
    // 横纵位移合计最多 1 个源图像素，让晶格结构在流动时仍清晰。
    vec2 shift = ripple * vec2(0.8, 0.6) * u_sourcePixel
      * crystalMask * u_strength;
    vec3 refracted = texture2D(u_image, uv + shift).rgb;
    // 位移前后的发光像素共同参与替换，让亮纹移动时不留下双影。
    float feature = max(cyanEmission(original.rgb), cyanEmission(refracted));
    color = mix(original.rgb, refracted, smoothstep(0.045, 0.48, feature));
    float breath = 0.5 + 0.5 * sin(u_phase.x);
    float change = mix(-0.34, 0.51, breath) * crystalMask
      * cyanEmission(color) * u_strength;
    color = exposeEmission(color, change);
  }

  // 沿原图的两条轴线筛选已有亮纹，发射器之间的暗部保留原始遮挡。
  float horizontalAxis = 1.0 - smoothstep(0.005, 0.022, distance.y);
  float horizontalExtent = smoothstep(0.421, 0.451, uv.x)
    * (1.0 - smoothstep(0.846, 0.868, uv.x));
  float horizontalMask = horizontalAxis * horizontalExtent
    * smoothstep(0.068, 0.096, distance.x);

  float verticalAxis = 1.0 - smoothstep(0.008, 0.025, distance.x);
  float verticalExtent = smoothstep(0.188, 0.212, uv.y)
    * (1.0 - smoothstep(0.65, 0.687, uv.y));
  float verticalMask = verticalAxis * verticalExtent
    * smoothstep(0.108, 0.143, distance.y);

  float beamMask = max(horizontalMask, verticalMask);
  if (beamMask > 0.0) {
    float travel = distance.x;
    float phaseOffset = delta.x > 0.0 ? 0.30 : 0.0;
    if (verticalMask > 0.0) {
      // 将纵向距离换算为同一源图像素尺度，让四束光以相同速度行进。
      travel = distance.y * (u_sourcePixel.x / u_sourcePixel.y);
      phaseOffset = delta.y > 0.0 ? 0.68 : 0.17;
    }
    float pulse = inwardPulse(travel, u_phase.w + phaseOffset);
    float change = mix(-0.16, 0.75, pulse) * beamMask
      * cyanEmission(original.rgb) * u_strength;
    color = exposeEmission(color, change);
  }

  gl_FragColor = vec4(color, original.a);
}
`;
}

function finite(value: number, fallback: number) {
  return Number.isFinite(value) ? value : fallback;
}

function fraction(value: number) {
  return value - Math.floor(value);
}

export function createLaboratoryRenderer(
  canvas: HTMLCanvasElement,
  image: HTMLImageElement,
  strength: number,
): LaboratoryRenderer | null {
  const imageWidth = image.naturalWidth;
  const imageHeight = image.naturalHeight;
  if (!image.complete || imageWidth <= 0 || imageHeight <= 0) return null;

  let gl: WebGLRenderingContext | null;
  try {
    gl = canvas.getContext("webgl", {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
      powerPreference: "low-power",
    });
  } catch {
    return null;
  }
  if (!gl || gl.isContextLost()) return null;
  const context = gl;
  let program: WebGLProgram | null = null;
  let vertex: WebGLShader | null = null;
  let fragment: WebGLShader | null = null;
  let buffer: WebGLBuffer | null = null;
  let texture: WebGLTexture | null = null;
  let disposed = false;
  let unavailable = false;

  function dispose() {
    if (disposed) return;
    disposed = true;
    // 失败路径也共用释放逻辑，避免在开发模式的重复挂载中保留 GPU 资源。
    if (buffer) context.deleteBuffer(buffer);
    if (texture) context.deleteTexture(texture);
    if (program) context.deleteProgram(program);
    if (vertex) context.deleteShader(vertex);
    if (fragment) context.deleteShader(fragment);
    buffer = texture = program = vertex = fragment = null;
  }

  function compile(type: number, source: string) {
    const shader = context.createShader(type);
    if (!shader) throw new Error("无法分配科研场景着色器");
    context.shaderSource(shader, source);
    context.compileShader(shader);
    if (!context.getShaderParameter(shader, context.COMPILE_STATUS)) {
      context.deleteShader(shader);
      throw new Error("科研场景着色器编译失败");
    }
    return shader;
  }

  function usable() {
    if (disposed || unavailable) return false;
    if (context.isContextLost()) unavailable = true;
    // 上下文恢复需要外层重新创建实例，不能继续使用旧的纹理与缓冲区句柄。
    return !unavailable;
  }

  try {
    const maximumTexture = context.getParameter(
      context.MAX_TEXTURE_SIZE,
    ) as number;
    if (imageWidth > maximumTexture || imageHeight > maximumTexture) {
      throw new Error("科研场景图像超出纹理尺寸限制");
    }
    const format = context.getShaderPrecisionFormat(
      context.FRAGMENT_SHADER,
      context.HIGH_FLOAT,
    );
    vertex = compile(context.VERTEX_SHADER, VERTEX_SHADER);
    fragment = compile(
      context.FRAGMENT_SHADER,
      fragmentShader(format && format.precision > 0 ? "highp" : "mediump"),
    );
    program = context.createProgram();
    if (!program) throw new Error("无法分配科研场景程序");
    context.attachShader(program, vertex);
    context.attachShader(program, fragment);
    context.linkProgram(program);
    if (!context.getProgramParameter(program, context.LINK_STATUS)) {
      throw new Error("科研场景程序链接失败");
    }
    context.deleteShader(vertex);
    context.deleteShader(fragment);
    vertex = fragment = null;

    buffer = context.createBuffer();
    texture = context.createTexture();
    if (!buffer || !texture) throw new Error("无法分配科研场景图像资源");
    context.bindBuffer(context.ARRAY_BUFFER, buffer);
    context.bufferData(
      context.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      context.STATIC_DRAW,
    );
    context.bindTexture(context.TEXTURE_2D, texture);
    // 不缩放或重采样源图；无 mipmap 的线性过滤也兼容非二次幂原始尺寸。
    context.pixelStorei(context.UNPACK_FLIP_Y_WEBGL, false);
    context.pixelStorei(context.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    context.texParameteri(
      context.TEXTURE_2D,
      context.TEXTURE_MIN_FILTER,
      context.LINEAR,
    );
    context.texParameteri(
      context.TEXTURE_2D,
      context.TEXTURE_MAG_FILTER,
      context.LINEAR,
    );
    context.texParameteri(
      context.TEXTURE_2D,
      context.TEXTURE_WRAP_S,
      context.CLAMP_TO_EDGE,
    );
    context.texParameteri(
      context.TEXTURE_2D,
      context.TEXTURE_WRAP_T,
      context.CLAMP_TO_EDGE,
    );
    context.texImage2D(
      context.TEXTURE_2D,
      0,
      context.RGBA,
      context.RGBA,
      context.UNSIGNED_BYTE,
      image,
    );
    if (context.getError() !== context.NO_ERROR || context.isContextLost()) {
      throw new Error("科研场景纹理上传失败");
    }

    const position = context.getAttribLocation(program, "a_position");
    const imageUniform = context.getUniformLocation(program, "u_image");
    const scaleUniform = context.getUniformLocation(program, "u_uvScale");
    const offsetUniform = context.getUniformLocation(program, "u_uvOffset");
    const phaseUniform = context.getUniformLocation(program, "u_phase");
    const strengthUniform = context.getUniformLocation(program, "u_strength");
    const sourcePixelUniform = context.getUniformLocation(
      program,
      "u_sourcePixel",
    );
    if (
      position < 0 ||
      !imageUniform ||
      !scaleUniform ||
      !offsetUniform ||
      !phaseUniform ||
      !strengthUniform ||
      !sourcePixelUniform
    )
      throw new Error("科研场景着色器参数不可用");

    context.useProgram(program);
    context.uniform1i(imageUniform, 0);
    context.uniform1f(
      strengthUniform,
      Math.max(0, Math.min(1, finite(strength, 0))),
    );
    context.uniform2f(sourcePixelUniform, 1 / imageWidth, 1 / imageHeight);
    context.disable(context.DEPTH_TEST);
    context.disable(context.CULL_FACE);
    context.disable(context.BLEND);
    const maximumViewport = context.getParameter(
      context.MAX_VIEWPORT_DIMS,
    ) as Int32Array;
    const maximumBuffer = context.getParameter(
      context.MAX_RENDERBUFFER_SIZE,
    ) as number;

    return {
      resize(width, height, pixelRatio, framing) {
        if (!usable()) return;
        const cssWidth = Math.max(1, finite(width, 1));
        const cssHeight = Math.max(1, finite(height, 1));
        const ratio = pixelRatio > 0 ? finite(pixelRatio, 1) : 1;
        const requestedWidth = cssWidth * ratio;
        const requestedHeight = cssHeight * ratio;
        // 4K与高像素比屏幕也按相同比例收缩，限制局部氛围效果的填充率和显存占用。
        const hardwareScale = Math.min(
          1,
          1920 / requestedWidth,
          1200 / requestedHeight,
          Math.min(maximumViewport[0], maximumBuffer) / requestedWidth,
          Math.min(maximumViewport[1], maximumBuffer) / requestedHeight,
        );
        const actualWidth = Math.max(
          1,
          Math.round(requestedWidth * hardwareScale),
        );
        const actualHeight = Math.max(
          1,
          Math.round(requestedHeight * hardwareScale),
        );
        if (canvas.width !== actualWidth) canvas.width = actualWidth;
        if (canvas.height !== actualHeight) canvas.height = actualHeight;
        context.viewport(0, 0, actualWidth, actualHeight);

        const cover = Math.max(cssWidth / imageWidth, cssHeight / imageHeight);
        const drawnWidth = imageWidth * cover;
        const drawnHeight = imageHeight * cover;
        const x = Math.max(0, Math.min(1, finite(framing?.x, 0.5)));
        const y = Math.max(0, Math.min(1, finite(framing?.y, 0.5)));
        const left = (cssWidth - drawnWidth) * x + finite(framing?.offsetX, 0);
        const top = (cssHeight - drawnHeight) * y + finite(framing?.offsetY, 0);
        context.useProgram(program);
        context.uniform2f(
          scaleUniform,
          cssWidth / drawnWidth,
          cssHeight / drawnHeight,
        );
        context.uniform2f(
          offsetUniform,
          -left / drawnWidth,
          -top / drawnHeight,
        );
      },
      render(seconds) {
        if (!usable()) return;
        const elapsed = finite(seconds, 0);
        const turn = Math.PI * 2;
        context.useProgram(program);
        context.bindBuffer(context.ARRAY_BUFFER, buffer);
        context.enableVertexAttribArray(position);
        context.vertexAttribPointer(position, 2, context.FLOAT, false, 0, 0);
        context.activeTexture(context.TEXTURE0);
        context.bindTexture(context.TEXTURE_2D, texture);
        // 在 CPU 上约束各自相位，长时间运行时仍能避免低精度 GPU 的计时抖动。
        context.uniform4f(
          phaseUniform,
          fraction(elapsed / 4.6) * turn,
          fraction(elapsed / 4.1) * turn,
          fraction(elapsed / 5.4) * turn,
          fraction(elapsed / 2.0),
        );
        context.drawArrays(context.TRIANGLES, 0, 6);
      },
      dispose,
    };
  } catch {
    dispose();
    return null;
  }
}
