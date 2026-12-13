(() => {
  // Texture coordinates measured on the generated lanternfish illustration.
  // Each cross-section describes the fish body. Fins are kept thin outside it.
  const body = [
    [0, .40, .42, 0], [.028, .362, .455, .012],
    [.065, .302, .497, .042], [.125, .259, .531, .069],
    [.20, .232, .570, .082], [.285, .240, .589, .081],
    [.37, .262, .615, .073], [.44, .269, .602, .068],
    [.50, .296, .597, .065], [.53, .322, .600, .063],
    [.61, .366, .581, .054],
    [.69, .397, .550, .041], [.77, .434, .524, .030],
    [.82, .427, .522, .021], [.865, .437, .512, .011],
    [.93, .445, .505, .005], [1, .452, .498, 0]
  ];
  const organs = [
    [251, 478], [293, 499], [328, 490], [362, 516],
    [375, 461], [398, 494], [439, 507], [482, 506],
    [522, 516], [564, 523], [580, 471], [609, 503],
    [643, 522], [654, 486], [678, 512], [706, 460],
    [717, 503], [762, 453], [779, 494], [819, 449],
    [835, 499], [880, 447], [907, 484], [942, 442],
    [957, 476], [998, 436], [1048, 462], [1101, 457],
    [1142, 457], [1200, 462]
  ];
  const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

  function section(u) {
    const index = body.findIndex(mark => mark[0] >= u);
    if (index < 1) return body[Math.max(0, index)];
    const left = body[index - 1];
    const right = body[index];
    const mix = (u - left[0]) / (right[0] - left[0]);
    return left.map((value, field) => value + (right[field] - value) * mix);
  }

  function surface(u, v) {
    const [, upper, lower, width] = section(u);
    const relative = (v - (upper + lower) / 2) * 2 / Math.max(.01, lower - upper);
    const curved = Math.sqrt(Math.max(0, 1 - relative * relative));
    return { relative, curved, z: width * curved };
  }

  function geometry() {
    const columns = 112;
    const rows = 72;
    const corners = [];
    const indexes = [];
    for (const side of [-1, 1]) {
      const base = corners.length / 8;
      for (let y = 0; y <= rows; y += 1) {
        for (let x = 0; x <= columns; x += 1) {
          const u = x / columns;
          const v = y / rows;
          const form = surface(u, v);
          const edge = clamp((1 - Math.abs(form.relative)) * 8, 0, 1);
          // Outlying fin membranes keep a mostly flat normal.
          const ny = -clamp(form.relative, -1, 1) * (.35 + .65 * edge);
          const nz = side * (.2 + .8 * form.curved);
          const nx = (u - .45) * (1 - form.curved) * .33;
          corners.push(u, v, form.z * side, nx, ny, nz, u, v);
        }
      }
      for (let y = 0; y < rows; y += 1) {
        for (let x = 0; x < columns; x += 1) {
          const a = base + y * (columns + 1) + x;
          const b = a + 1;
          const c = a + columns + 1;
          const d = c + 1;
          indexes.push(a, c, b, b, c, d);
        }
      }
    }
    return { corners: new Float32Array(corners), indexes: new Uint16Array(indexes) };
  }

  const vertexSource = `
    attribute vec3 a_position;
    attribute vec3 a_normal;
    attribute vec2 a_uv;
    uniform vec2 u_size;
    uniform float u_ratio;
    uniform mediump float u_roll;
    varying vec2 v_uv;
    varying vec3 v_normal;
    varying vec3 v_viewNormal;

    vec3 turn(vec3 point, float roll, float yaw) {
      float c = cos(roll);
      float s = sin(roll);
      vec3 rolled = vec3(point.x, point.y*c - point.z*s, point.y*s + point.z*c);
      return vec3(
        rolled.x*cos(yaw) + rolled.z*sin(yaw),
        rolled.y,
        rolled.z*cos(yaw) - rolled.x*sin(yaw)
      );
    }

    void main() {
      float yaw = -0.23 * smoothstep(0.0, 1.4, -u_roll);
      vec3 p = vec3(a_position.x - 0.5, (0.46 - a_position.y) * u_ratio, a_position.z);
      p = turn(p, u_roll, yaw);
      float perspective = 1.0 + p.z*0.24;
      gl_Position = vec4(
        p.x * u_size.x * perspective,
        p.y * u_size.y * perspective - 0.015,
        -p.z, 1.0
      );
      v_uv = a_uv;
      v_normal = a_normal;
      v_viewNormal = turn(a_normal, u_roll, yaw);
    }
  `;

  const fragmentSource = `
    precision mediump float;
    uniform sampler2D u_skin;
    uniform sampler2D u_organs;
    uniform float u_top;
    uniform float u_belly;
    uniform mediump float u_roll;
    varying vec2 v_uv;
    varying vec3 v_normal;
    varying vec3 v_viewNormal;

    void main() {
      vec4 texel = texture2D(u_skin, v_uv);
      if (texel.a < 0.018) discard;
      vec3 normal = normalize(v_normal);
      float downlight = 0.60 + 0.50 * max(0.0, dot(normal, vec3(0.10, 0.95, 0.28)));
      float viewing = 0.58 + 0.42 * pow(clamp(normalize(v_viewNormal).z, 0.0, 1.0), 0.53);
      float luminance = (0.33 + 0.96 * u_top * downlight) * viewing;
      vec3 tissue = texel.rgb * (vec3(0.84, 0.97, 1.07) * luminance);
      tissue += vec3(0.003, 0.014, 0.019) * (1.0 - luminance);
      // The underside is in the shadow of the overhead light. From below,
      // the camera sees its own radiance against the lit water beyond it.
      // This qualitative light balance preserves the textured opaque fish.
      float below = smoothstep(0.56, 1.46, -u_roll);
      float center = (v_uv.x - 0.42) * 3.4;
      float falloff = 0.42 + 0.58 * exp(-center * center);
      vec3 underside = vec3(0.036, 0.083, 0.120)
        + u_belly * falloff * vec3(0.044, 0.087, 0.108);
      underside += (texel.rgb - 0.16) * vec3(0.06, 0.08, 0.10);
      tissue = mix(tissue, underside, below * 0.97);
      vec3 emit = texture2D(u_organs, v_uv).rgb;
      float appearance = clamp(0.40 - normal.y * 0.56, 0.07, 0.95);
      float light = u_belly * appearance * mix(1.0, 0.53, below);
      tissue += (emit.r*vec3(0.64, 0.97, 1.10) * 0.86
        + emit.g*vec3(0.075, 0.40, 0.52) * 0.55
        + emit.b*vec3(0.025, 0.19, 0.22) * 0.26) * light;
      gl_FragColor = vec4(tissue, texel.a);
    }
  `;

  function shader(gl, type, source) {
    const handle = gl.createShader(type);
    gl.shaderSource(handle, source);
    gl.compileShader(handle);
    if (gl.getShaderParameter(handle, gl.COMPILE_STATUS)) return handle;
    const detail = gl.getShaderInfoLog(handle);
    gl.deleteShader(handle);
    throw new Error(detail);
  }

  function program(gl) {
    const vertex = shader(gl, gl.VERTEX_SHADER, vertexSource);
    const fragment = shader(gl, gl.FRAGMENT_SHADER, fragmentSource);
    const handle = gl.createProgram();
    gl.attachShader(handle, vertex);
    gl.attachShader(handle, fragment);
    gl.linkProgram(handle);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    if (!gl.getProgramParameter(handle, gl.LINK_STATUS)) {
      const detail = gl.getProgramInfoLog(handle);
      gl.deleteProgram(handle);
      throw new Error(detail);
    }
    return handle;
  }

  function makeOrganMap() {
    const map = document.createElement('canvas');
    map.width = 1536;
    map.height = 864;
    const context = map.getContext('2d');
    context.fillStyle = '#000';
    context.fillRect(0, 0, map.width, map.height);
    context.globalCompositeOperation = 'lighter';

    for (const [x, y] of organs) {
      for (const [radius, channel] of [[6.8, '255,0,0'], [19, '0,255,0'], [46, '0,0,255']]) {
        const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
        gradient.addColorStop(0, `rgba(${channel},1)`);
        gradient.addColorStop(.30, `rgba(${channel},.48)`);
        gradient.addColorStop(1, `rgba(${channel},0)`);
        context.fillStyle = gradient;
        context.fillRect(x - radius, y - radius, radius * 2, radius * 2);
      }
    }
    return map;
  }

  function texture(gl, unit, source) {
    const handle = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, handle);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return handle;
  }

  function createVolume(image) {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: false });
    if (!gl) return null;
    const handle = program(gl);
    const { corners, indexes } = geometry();
    const vertices = gl.createBuffer();
    const triangles = gl.createBuffer();
    gl.useProgram(handle);
    gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
    gl.bufferData(gl.ARRAY_BUFFER, corners, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, triangles);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indexes, gl.STATIC_DRAW);
    for (const [name, size, offset] of [
      ['a_position', 3, 0], ['a_normal', 3, 3], ['a_uv', 2, 6]
    ]) {
      const location = gl.getAttribLocation(handle, name);
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, 32, offset * 4);
    }
    const skin = texture(gl, 0, image);
    const emit = texture(gl, 1, makeOrganMap());
    const uniforms = Object.fromEntries(
      ['size', 'ratio', 'roll', 'top', 'belly', 'skin', 'organs'].map(name =>
        [name, gl.getUniformLocation(handle, `u_${name}`)])
    );
    gl.uniform1i(uniforms.skin, 0);
    gl.uniform1i(uniforms.organs, 1);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);

    return {
      canvas,
      draw(width, height, fishWidth, roll, topLight, bellyLight) {
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
        }
        gl.viewport(0, 0, width, height);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.uniform2f(uniforms.size, 2 * fishWidth / width, 2 * fishWidth / height);
        gl.uniform1f(uniforms.ratio, image.naturalHeight / image.naturalWidth);
        gl.uniform1f(uniforms.roll, roll);
        gl.uniform1f(uniforms.top, topLight);
        gl.uniform1f(uniforms.belly, bellyLight);
        gl.drawElements(gl.TRIANGLES, indexes.length, gl.UNSIGNED_SHORT, 0);
      },
      lost() { return gl.isContextLost(); },
      destroy() {
        gl.deleteTexture(skin);
        gl.deleteTexture(emit);
        gl.deleteBuffer(vertices);
        gl.deleteBuffer(triangles);
        gl.deleteProgram(handle);
      }
    };
  }

  function drawFlat(context, image, width, height, fishWidth, roll, topLight, bellyLight) {
    const ratio = image.naturalHeight / image.naturalWidth;
    const squeeze = 1 - .57 * Math.sin(Math.abs(roll));
    const fishHeight = fishWidth * ratio * squeeze;
    const x = (width - fishWidth) / 2;
    const y = height * .5075 - fishHeight * .46;
    context.save();
    context.filter = `brightness(${.33 + topLight * .94})`;
    context.drawImage(image, x, y, fishWidth, fishHeight);
    context.filter = 'none';
    context.globalCompositeOperation = 'source-atop';
    const below = clamp((Math.abs(roll) - .56) / .90, 0, 1);
    if (below > 0) {
      const fill = context.createLinearGradient(x, 0, x + fishWidth, 0);
      for (const [stop, falloff] of [[0, .48], [.42, 1], [1, .40]]) {
        const r = Math.round(9 + bellyLight * falloff * 11);
        const g = Math.round(21 + bellyLight * falloff * 22);
        const b = Math.round(31 + bellyLight * falloff * 28);
        fill.addColorStop(stop, `rgba(${r},${g},${b},${below * .97})`);
      }
      context.fillStyle = fill;
      context.fillRect(x, y, fishWidth, fishHeight);
    }
    const light = bellyLight * (.27 + .71 * Math.sin(Math.abs(roll))) * (1 - .56 * below);
    if (light > 0) {
      for (const [u, v] of organs) {
        const spotX = x + fishWidth * u / 1536;
        const spotY = y + fishHeight * v / 864;
        const radius = Math.max(2, fishWidth * .013);
        const glow = context.createRadialGradient(spotX, spotY, 0, spotX, spotY, radius);
        glow.addColorStop(0, `rgba(150,240,255,${light})`);
        glow.addColorStop(.25, `rgba(72,196,225,${light * .54})`);
        glow.addColorStop(1, 'rgba(28,145,188,0)');
        context.fillStyle = glow;
        context.fillRect(spotX - radius, spotY - radius, radius * 2, radius * 2);
      }
    }
    context.restore();
  }

  window.DiveFish = class DiveFish {
    constructor(canvas, options = {}) {
      this.canvas = canvas;
      this.context = canvas.getContext('2d');
      this.image = options.image;
      this.key = '';
      this.volume = undefined;
    }

    render({ angle = -.72, topLight = .58, bellyLight = .12, active = true } = {}) {
      if (!this.context) return;
      if (!active) {
        if (this.key) this.context.clearRect(0, 0, this.canvas.width, this.canvas.height);
        this.key = '';
        return;
      }
      if (!this.image?.naturalWidth) return;

      const density = Math.min(window.devicePixelRatio || 1, 1.75);
      const width = Math.round(this.canvas.clientWidth * density);
      const height = Math.round(this.canvas.clientHeight * density);
      if (!width || !height) return;
      const roll = -.10 - (clamp(angle, -1, 1) + 1) * .70;
      const upper = clamp(topLight, 0, 1);
      const lower = clamp(bellyLight, 0, 1);
      const key = [width, height, roll.toFixed(4), upper.toFixed(3), lower.toFixed(3)].join('|');
      if (key === this.key && !this.volume?.lost()) return;
      this.key = key;

      if (this.canvas.width !== width || this.canvas.height !== height) {
        this.canvas.width = width;
        this.canvas.height = height;
      }
      this.context.clearRect(0, 0, width, height);
      if (this.volume === undefined) {
        // File-origin policies or unavailable graphics acceleration can block a
        // texture upload. The same image and controls then use the 2D projection.
        try { this.volume = createVolume(this.image); }
        catch { this.volume = null; }
      }
      const fishWidth = Math.min(width * .86, height * 1.88);
      if (this.volume && !this.volume.lost()) {
        this.volume.draw(width, height, fishWidth, roll, upper, lower);
        this.context.drawImage(this.volume.canvas, 0, 0);
      } else {
        drawFlat(this.context, this.image, width, height, fishWidth, roll, upper, lower);
      }
    }

    destroy() {
      this.volume?.destroy();
      this.volume = null;
      if (this.context) this.context.clearRect(0, 0, this.canvas.width, this.canvas.height);
      this.key = '';
    }
  };
})();
